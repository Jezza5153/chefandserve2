/** The ways to hire a cook side by side, with what stays the hirer's own job in each. */

type Row = {
  model: string;
  flexibility: string;
  risk: string;
  bestFor: string;
  highlight?: boolean;
};

export function ComparisonTable({ rows }: { rows: Row[] }) {
  return (
    <div className="my-8 overflow-x-auto">
      <table className="w-full border-collapse text-left text-sm md:text-base">
        <thead>
          <tr className="bg-burgundy text-white">
            <th className="border border-burgundy px-3 py-3 font-medium md:px-4">Vorm</th>
            <th className="border border-burgundy px-3 py-3 font-medium md:px-4">
              Hoe lang
            </th>
            <th className="border border-burgundy px-3 py-3 font-medium md:px-4">
              Wat bij u blijft
            </th>
            <th className="border border-burgundy px-3 py-3 font-medium md:px-4">
              Past bij
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr
              key={row.model}
              className={`${
                row.highlight
                  ? "bg-burgundy-50 font-medium"
                  : i % 2 === 0
                    ? "bg-white"
                    : "bg-bg-gray"
              }`}
            >
              <td className="border border-gray-200 px-3 py-3 md:px-4">
                <strong>{row.model}</strong>
              </td>
              <td className="border border-gray-200 px-3 py-3 md:px-4">{row.flexibility}</td>
              <td className="border border-gray-200 px-3 py-3 md:px-4">{row.risk}</td>
              <td className="border border-gray-200 px-3 py-3 md:px-4">{row.bestFor}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export const standardComparisonRows: Row[] = [
  {
    model: "Via een bureau: payroll of uitzenden",
    flexibility: "Per dienst, week of seizoen",
    risk: "De leiding, een veilige werkplek, een paar plichten in uw administratie, en aansprakelijkheid als het bureau zijn loonheffing of btw niet betaalt",
    bestFor: "Een gewone plek in het rooster die tijdelijk open is",
    highlight: true,
  },
  {
    model: "Zzp",
    flexibility: "Tot de opdracht klaar is",
    risk: "Het risico dat het toch een dienstverband blijkt, met een naheffing voor u",
    bestFor: "Een eigen opdracht: menuadvies, een eigen concept of een workshop",
  },
  {
    model: "Zelf in dienst",
    flexibility: "Volgens het contract",
    risk: "Alles: loon, loonheffing, verzuim en opzegging",
    bestFor: "De ploeg die u wilt houden",
  },
];
