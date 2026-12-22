type Options = { mayBeProduction?: boolean };
export function judge(
  env: Record<string, string | undefined>,
  options?: Options,
): { refuse: string; endpoint?: undefined } | { refuse?: undefined; endpoint: string };
export function guard(options?: Options): void;
