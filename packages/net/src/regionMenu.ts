/** "Select your region" menu. Names come from the network, so they are set as text only. */
export interface RegionSource {
  servers(): { id: string; name: string; latency: number | null; current: boolean }[];
  select(id: string | null): Promise<void>;
  readonly selected: string | null;
  onServersChanged(listener: () => void): () => void;
}

export function createRegionMenu(source: RegionSource, parent: HTMLElement, label = "Region") {
  const wrapper = document.createElement("label");
  const text = document.createElement("span");
  const select = document.createElement("select");
  text.textContent = `${label} `;
  wrapper.append(text, select);
  parent.append(wrapper);

  const render = () => {
    const servers = source.servers();
    const automatic = servers.find((s) => s.current);
    const option = (value: string, title: string) => new Option(title, value);
    select.replaceChildren(
      option("", source.selected === null && automatic ? `Automatic (${automatic.name})` : "Automatic"),
      ...servers.map((s) => option(s.id, `${s.name} - ${s.latency === null ? "offline" : `${s.latency} ms`}`)),
    );
    select.value = source.selected ?? "";
  };
  select.addEventListener("change", () => void source.select(select.value || null));
  const stop = source.onServersChanged(render);
  render();
  return () => {
    stop();
    wrapper.remove();
  };
}
