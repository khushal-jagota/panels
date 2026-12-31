/** What the home or the Mac app wrote into the page. Earlier ones write only the second name. */
export const pageMeta = (name: "app-sha" | "server-address", page: ParentNode = document): HTMLMetaElement | null =>
  page.querySelector<HTMLMetaElement>(`meta[name="regular-staff-${name}"]`)
    ?? page.querySelector<HTMLMetaElement>(`meta[name="panels-${name}"]`);
