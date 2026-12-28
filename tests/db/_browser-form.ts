/** What a browser sends of the form on a page. */
const plain = (text: string) => text.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&");

/** The form the way a browser sends it when nobody touches it. */
export function formOn(html: string): FormData {
  const form = new FormData();
  for (const [tag] of html.matchAll(/<input[^>]*>/g)) {
    const at = (name: string) => tag.match(new RegExp(` ${name}="([^"]*)"`))?.[1];
    const type = at("type");
    const ticks = type === "checkbox" || type === "radio";
    if (ticks && !/ checked=/.test(tag)) continue;
    // A field of one line has no line ends: a browser glues the lines together.
    if (at("name")) form.set(at("name")!, plain(at("value") ?? (ticks ? "on" : "")).replace(/[\r\n]/g, ""));
  }
  for (const [, name, options] of html.matchAll(/<select name="(\w+)"[^>]*>(.*?)<\/select>/gs)) {
    form.set(name!, plain(options!.match(/value="([^"]*)" selected/)?.[1] ?? options!.match(/value="([^"]*)"/)![1]!));
  }
  for (const [, name, text] of html.matchAll(/<textarea[^>]*name="(\w+)"[^>]*>(.*?)<\/textarea>/gs)) {
    form.set(name!, plain(text!).replace(/\r\n?|\n/g, "\r\n"));
  }
  return form;
}
