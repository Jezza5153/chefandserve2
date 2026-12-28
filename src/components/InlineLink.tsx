import Link from "next/link";

/** A link inside running text. A link to another site opens in a new tab. */
export function InlineLink({ href, children }: { href: string; children: React.ReactNode }) {
  const isExternal = href.startsWith("http") && !href.includes("chefandserve.nl");
  if (isExternal) {
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="text-burgundy underline-offset-4 hover:underline"
      >
        {children}
      </a>
    );
  }
  return (
    <Link href={href} className="text-burgundy underline-offset-4 hover:underline">
      {children}
    </Link>
  );
}
