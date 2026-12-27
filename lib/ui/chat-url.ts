// Opening the chat dock is a URL state change, not a page navigation: the
// dock reads ?chat=1 from useSearchParams, and Next integrates pushState /
// replaceState with the router, so the panel opens instantly wherever you are.

export function openChat(attach?: string): void {
  const url = new URL(window.location.href);
  url.searchParams.set("chat", "1");
  if (attach) url.searchParams.set("attach", attach);
  else url.searchParams.delete("attach");
  window.history.pushState(null, "", url);
}

export function closeChat(): void {
  const url = new URL(window.location.href);
  url.searchParams.delete("chat");
  url.searchParams.delete("attach");
  window.history.replaceState(null, "", url);
}