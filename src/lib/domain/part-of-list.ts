/** A list that stops at a limit says how many rows there are, so nobody takes a part for the total. */
import { sql } from "drizzle-orm";

/** "meer": there are more than these, and nobody counted them. */
export type Part<Row> = { rows: Row[]; total: number | "meer" };

/** Beside every row, how many there are without the LIMIT. */
export const countAll = sql<number>`(count(*) over ())::int`;

/** For a long table: read one row more than the limit, and it shows whether there are more. */
export const partOf = <Row>(read: Row[], limit: number): Part<Row> => ({
  rows: read.slice(0, limit),
  total: read.length > limit ? "meer" : read.length,
});

/** "12", or "Meer dan 20" when nobody counted them. */
export const howMany = ({ rows, total }: Part<unknown>): string => (total === "meer" ? `Meer dan ${rows.length}` : String(total));
