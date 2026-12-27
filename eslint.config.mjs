// `npm run lint` runs ESLint on src/ with these rules, and so does `npm run build`: `next build` no longer lints.
import { defineConfig } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTypescript,
  { rules: { "react/no-unescaped-entities": "off" } },
  {
    // The servers run in UTC, the work is in Dutch time. A date shown or taken apart by hand is
    // right on a laptop in the Netherlands and an hour or a day off on the server.
    files: ["src/**/*.ts", "src/**/*.tsx"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "CallExpression[callee.property.name=/^toLocale(Date|Time)String$/]",
          message: "Show a date with formatDutchDay, formatDutchTime, formatDutchDateTime or formatDutchRange from @/lib/dutch-time."
        },
        {
          selector: "MemberExpression[object.name='Intl'][property.name='DateTimeFormat']",
          message: "Show a date with formatDutchDay, formatDutchTime, formatDutchDateTime or formatDutchRange from @/lib/dutch-time."
        },
        {
          // Without options: a date called ...At or ...Date, or new Date(...). Numbers may use toLocaleString.
          selector: "CallExpression[callee.property.name='toLocaleString']:matches([callee.object.callee.name='Date'], [callee.object.name=/(At|Date)$/], [callee.object.property.name=/(At|Date)$/])",
          message: "Show a date with formatDutchDateTime or formatDutchStamp from @/lib/dutch-time."
        },
        {
          selector: "CallExpression[callee.property.name='toLocaleString'] > ObjectExpression > Property[key.name=/^(timeZone|dateStyle|timeStyle|weekday|day|month|year|hour|minute|second)$/]",
          message: "Show a date with formatDutchDateTime or formatDutchStamp from @/lib/dutch-time."
        },
        {
          selector: "CallExpression[callee.property.name=/^(get|set)(Date|Day|Month|FullYear|(UTC)?(Hours|Minutes|Seconds|Milliseconds))$/]",
          message: "This is the clock of the server or of the browser. Use @/lib/dutch-time: amsterdamDayKey, addDaysToKey and weekdayOfKey for days, amsterdamMidnightUtc and getDutchDayRange for the edges of a day, parseDutchDateTime for a typed time."
        },
        {
          // new Date(), new Date(Date.now() - ...) and now. A column for a plain date may be cut like this.
          selector: "CallExpression[callee.object.callee.property.name='toISOString'][callee.property.name=/^(slice|split|substring)$/]:matches([callee.object.callee.object.callee.name='Date'][callee.object.callee.object.arguments.length=0], [callee.object.callee.object.arguments.0.type='BinaryExpression'], [callee.object.callee.object.name=/^(now|today)$/])",
          message: "Between midnight and 02:00 this is yesterday. Today is amsterdamDayKey(new Date()) from @/lib/dutch-time."
        },
        {
          selector: "NewExpression[callee.name='Date']:matches([arguments.length>1], [arguments.0.type='TemplateLiteral']:has(TemplateElement[value.raw=/T(\\d\\d:\\d\\d(:\\d\\d)?)?$/]))",
          message: "This is the clock of the server or of the browser. Use parseDutchDateTime for a typed time and amsterdamMidnightUtc for the start of a day, from @/lib/dutch-time."
        },
        {
          selector: "TemplateElement[value.raw=/\\bcurrent_date\\b/i]",
          message: "The database runs in UTC too. Today is (now() AT TIME ZONE 'Europe/Amsterdam')::date."
        },
        ...[":function > BlockStatement", "Program"].map((action) => ({
          selector: `${action}:has(> ExpressionStatement[directive='use server']) CallExpression[callee.name='redirect']`,
          message: "In a server action use goTo from @/lib/go-to. After redirect() the menu, the badges and Back show old data."
        }))
      ],
    },
  },
  {
    // This is the module that the messages above point to.
    files: ["src/lib/dutch-time.ts"],
    rules: { "no-restricted-syntax": "off" },
  },
  {
    // A calendar file (.ics) holds its times in UTC. The calendar app turns them into local time.
    files: ["src/lib/calendar/ics.ts"],
    rules: { "no-restricted-syntax": "off" },
  },
  {
    // The year at the bottom of the public website.
    files: ["src/components/Footer.tsx"],
    rules: { "no-restricted-syntax": "off" },
  },
]);
