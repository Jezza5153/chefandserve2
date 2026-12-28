/** The samples behind `previews/emails`: each fills the mail as it is today, so whoever writes the texts sees the real one. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { render } from "@react-email/components";

type Props = Record<string, unknown>;
const samples = JSON.parse(readFileSync("previews/emails/_inventory.json", "utf8")) as { name: string; sampleProps: Props }[];

/** The sample, and what is in it that the mail did not ask for. */
function watched(sample: Props) {
  const left = new Set<string>();
  const watch = (of: Props, path: string): Props => {
    for (const key of Object.keys(of)) left.add(path + key);
    return new Proxy(of, { get: (from, key) => (left.delete(path + String(key)), Reflect.get(from, key) as unknown) });
  };
  const lists = Object.entries(sample).map(([key, value]) => [
    key,
    Array.isArray(value) ? value.map((item) => (typeof item === "object" ? watch(item as Props, `${key}.`) : (item as unknown))) : value,
  ]);
  return { props: watch(Object.fromEntries(lists) as Props, ""), left };
}

for (const { name, sampleProps } of samples) {
  test(`${name} is filled by its sample, and uses all of it`, async () => {
    const mail = ((await import(`@/emails/${name}`)) as Record<string, (props: Props) => React.ReactElement>)[name]!;
    const { props, left } = watched(sampleProps);
    const html = await render(mail(props));
    const text = html.replace(/<style[\s\S]*?<\/style>|<!--.*?-->/g, "").replace(/<[^>]+>/g, " ");
    assert.doesNotMatch(text, /undefined|NaN|Invalid Date|\[object/);
    assert.deepEqual([...left], []);
  });
}
