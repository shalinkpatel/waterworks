defmodule Ww.Mailbox do
  @moduledoc false
  use GenServer

  alias Ww.Store

  def subscribe(id, pid) do
    with {:ok, mailbox} <- ensure_started(id) do
      GenServer.call(mailbox, {:subscribe, pid})
    end
  end

  def notify(id) do
    case :global.whereis_name({:ww_mailbox, id}) do
      :undefined -> :ok
      pid -> GenServer.cast(pid, :notify)
    end
  end

  @doc "Stops the mailbox and tells its subscribers (sockets, tails) to disconnect."
  def stop(id) do
    for pid <- :pg.get_members(:ww, {:endpoint, id}), do: send(pid, :ww_deregistered)

    case :global.whereis_name({:ww_mailbox, id}) do
      :undefined -> :ok
      pid -> DynamicSupervisor.terminate_child({Ww.MailboxSupervisor, node(pid)}, pid)
    end

    :ok
  end

  defp ensure_started(id) do
    case :global.whereis_name({:ww_mailbox, id}) do
      :undefined ->
        case DynamicSupervisor.start_child(Ww.MailboxSupervisor, {__MODULE__, id}) do
          {:ok, pid} ->
            {:ok, pid}

          {:error, {:already_started, pid}} ->
            {:ok, pid}

          {:error, _reason} ->
            case :global.whereis_name({:ww_mailbox, id}) do
              :undefined -> {:error, :mailbox_unavailable}
              pid -> {:ok, pid}
            end
        end

      pid ->
        {:ok, pid}
    end
  end

  def start_link(id) do
    GenServer.start_link(__MODULE__, id, name: {:global, {:ww_mailbox, id}})
  end

  @impl true
  def init(id) do
    canvas? = canvas_endpoint?(id)
    members = :pg.get_members(:ww, {:endpoint, id})

    state =
      if canvas? do
        subs =
          Map.new(members, fn pid ->
            {pid, {Process.monitor(pid), MapSet.new()}}
          end)

        %{id: id, canvas?: true, subscribers: subs}
      else
        subscriber = List.first(members)
        monitor = if subscriber, do: Process.monitor(subscriber)
        %{id: id, canvas?: false, subscriber: subscriber, monitor: monitor, delivered: MapSet.new()}
      end

    {:ok, state, {:continue, :restore}}
  end

  @impl true
  def handle_continue(:restore, state), do: {:noreply, deliver_pending(state)}

  @impl true
  def handle_call({:subscribe, pid}, _from, %{canvas?: true} = state) do
    state =
      if Map.has_key?(state.subscribers, pid) do
        state
      else
        mon = Process.monitor(pid)
        %{state | subscribers: Map.put(state.subscribers, pid, {mon, MapSet.new()})}
      end

    {:reply, :ok, deliver_pending(state)}
  end

  def handle_call({:subscribe, pid}, _from, %{subscriber: pid} = state),
    do: {:reply, :ok, state}

  def handle_call({:subscribe, pid}, _from, state) do
    if state.monitor, do: Process.demonitor(state.monitor, [:flush])
    if state.subscriber, do: remove_presence(state.id, state.subscriber)
    monitor = Process.monitor(pid)
    state = %{state | subscriber: pid, monitor: monitor, delivered: MapSet.new()}
    {:reply, :ok, deliver_pending(state)}
  end

  @impl true
  def handle_cast(:notify, state), do: {:noreply, deliver_pending(state)}

  @impl true
  def handle_info({:DOWN, _monitor, :process, pid, _reason}, %{canvas?: true} = state) do
    if Map.has_key?(state.subscribers, pid) do
      remove_presence(state.id, pid)
      {:noreply, %{state | subscribers: Map.delete(state.subscribers, pid)}}
    else
      {:noreply, state}
    end
  end

  def handle_info({:DOWN, monitor, :process, _pid, _reason}, %{monitor: monitor} = state) do
    {:noreply, %{state | subscriber: nil, monitor: nil, delivered: MapSet.new()}}
  end

  def handle_info(_message, state), do: {:noreply, state}

  defp canvas_endpoint?(id) do
    case Store.get_endpoint(id) do
      %{metadata: %{"tool" => "canvas"}} -> true
      _ -> false
    end
  end

  defp remove_presence(id, subscriber) do
    if node(subscriber) == node() do
      :pg.leave(:ww, {:endpoint, id}, subscriber)
    else
      :rpc.call(node(subscriber), :pg, :leave, [:ww, {:endpoint, id}, subscriber])
    end
  end

  defp deliver_pending(%{canvas?: true, subscribers: subs} = state) when map_size(subs) == 0,
    do: state

  defp deliver_pending(%{canvas?: true} = state) do
    pending = Store.pending(state.id)
    pending_ids = MapSet.new(pending, & &1.id)

    subscribers =
      Map.new(state.subscribers, fn {pid, {mon, seen}} ->
        seen = MapSet.intersection(seen, pending_ids)

        seen =
          Enum.reduce(pending, seen, fn message, acc ->
            if MapSet.member?(acc, message.id) do
              acc
            else
              send(pid, {:ww_message, message})
              MapSet.put(acc, message.id)
            end
          end)

        {pid, {mon, seen}}
      end)

    %{state | subscribers: subscribers}
  end

  defp deliver_pending(%{subscriber: nil} = state), do: state

  defp deliver_pending(state) do
    pending = Store.pending(state.id)
    pending_ids = MapSet.new(pending, & &1.id)
    delivered = MapSet.intersection(state.delivered, pending_ids)

    delivered =
      Enum.reduce(pending, delivered, fn message, seen ->
        if MapSet.member?(seen, message.id) do
          seen
        else
          send(state.subscriber, {:ww_message, message})
          MapSet.put(seen, message.id)
        end
      end)

    %{state | delivered: delivered}
  end
end
