// One of Antibrow's own proxies is written antibrow:<id>. It has no address to
// show, so it goes by the end of its id, as in Antibrow's own app.
export const MANAGED = 'antibrow:';

export const managedName = (id: string) => `Antibrow ${id.slice(-6)}`;

export const proxyName = (label: string) => (label.startsWith(MANAGED) ? managedName(label.slice(MANAGED.length)) : label);
