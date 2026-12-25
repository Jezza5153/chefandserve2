/** Which messages wake up the office, and which can wait. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { isUrgent } from "@/lib/domain/urgent-words";

const urgent = [
  "Ik ben ziek en kan vanavond niet werken.",
  "Goedemorgen, ik ben helaas ZIEK geworden",
  "Hierbij meld ik mij ziek, ik heb koorts",
  "Mijn zieke collega komt vandaag niet",
  "Ik voel me niet lekker, sorry",
  "Ik ben zaterdag verhinderd",
  "Ik kan morgen door mijn rug helaas niet komen",
  "Ik kan niet komen",
  "Hoi, ik kan morgen niet. Groet Sam",
  "We kunnen zaterdagavond niet op tijd komen",
  "Ik heb een ongeluk gehad op de A10",
  "De trein staat stil, ik kom te laat",
  "Jullie chef is een no-show",
  "De kok is niet komen opdagen",
  "De chef is niet verschenen, wat nu?",
  "Er is spoed bij",
  "I'm sick and can't come tonight",
  "Sorry, I can’t make it tomorrow",
  "I am ill",
  "I had an accident",
  "I'm running late, 20 minutes",
  "Your chef did not show up",
  "I am unable to work this weekend",
  "Ik ga het vanavond niet redden",
  "Ik kan er morgen niet bij zijn",
  "Ik ben er zaterdag helaas niet",
  "Zaterdag lukt me niet",
  "Ik meld me af voor morgen",
  "Ik kan toch niet zaterdag",
  "Ik kom 20 minuten later",
  "Ik heb buikgriep",
  "Ik lig in het ziekenhuis",
  "De chef is er nog niet",
  "Dit is een spoedgeval",
  "I won't be able to come tonight",
  "I cant come today",
  "I'll be 20 minutes late",
  "I'm not feeling well",
  "The chef never showed up",
];
const canWait = [
  "ziekenhuis Oost zoekt een kok",
  "Vraag over mijn ziektekostenverzekering",
  "Ik ben niet meer ziek en weer beschikbaar",
  "Het heeft geen spoed",
  "Dit is niet dringend",
  "Ik heb per ongeluk twee keer mijn uren ingevuld",
  "Gelukkig is alles goed gegaan",
  "Laat het me weten als het past",
  "Ik werk graag de late dienst",
  "I prefer the late shift",
  "I'll be there on Friday, still happy to help",
  "I filled in the form twice by accident",
  "Kan ik mijn loonstrook krijgen?",
  "Dat kan niet kloppen, wilt u de factuur nakijken?",
  "Ik kan de app niet openen",
  "De verlaten keuken is mooi verbouwd",
  "Wij zoeken voor maart een sous-chef",
  "Is het al te laat om me aan te melden?",
  "Ik ben niet langer ziek",
  "De chef is niet tevreden over de keuken",
  "Klik hier om u af te melden voor deze nieuwsbrief",
  "That date won't work for us",
  "I can't wait to work with you",
  "Ik kom later deze week mijn schort brengen",
];

for (const text of urgent) {
  test(`urgent: ${text}`, () => {
    assert.ok(isUrgent("Bericht", text), "in the text");
    assert.ok(isUrgent(text, ""), "in the subject");
  });
}
for (const text of canWait) {
  test(`can wait: ${text}`, () => {
    assert.ok(!isUrgent("Bericht", text), "in the text");
    assert.ok(!isUrgent(text, ""), "in the subject");
  });
}

test("a word is found when it is split over lines or stands between marks", () => {
  assert.ok(isUrgent("", "Hallo,\r\n\r\nik kan\r\nniet komen."));
  assert.ok(isUrgent("", "Ik kan morgen niet\nGroet Sam"));
  assert.ok(isUrgent("", "Helaas (ziek)."));
});

const older: [program: string, quoted: string][] = [
  ["Gmail", "Op ma 14 dec 2026 om 08:12 schreef Sam Kok <sam@test.invalid>:\n\nIk ben ziek, ik kan niet komen."],
  ["Gmail, line broken in two", "Op ma 14 dec 2026 om 08:12 schreef Sam Kok\n<sam@test.invalid>:\n\nIk ben ziek."],
  ["Apple", "Op 14 dec. 2026 om 08:12 heeft Sam Kok <sam@test.invalid> het volgende geschreven:\n\nIk ben ziek."],
  ["Gmail in English", "On Mon, Dec 14, 2026 at 8:12 AM Sam Kok <sam@test.invalid> wrote:\n\nI am sick."],
  ["Outlook", "Van: Sam Kok <sam@test.invalid>\nVerzonden: maandag 14 december 2026 08:12\nAan: Kantoor\nOnderwerp: Ziek\n\nIk ben ziek."],
  ["Outlook in English", "-----Original Message-----\nFrom: Sam Kok\nSent: Monday\n\nI am sick."],
  ["marked lines", "Op ma 14 dec 2026 schreef Sam Kok:\n> Ik ben ziek, ik kan niet komen.\n> > Spoed!"],
];
for (const [program, quoted] of older) {
  test(`what stands in the older mail does not count (${program})`, () => {
    assert.ok(!isUrgent("Re: Ziekmelding", `Dank je, beterschap en tot volgende week.\n\n${quoted}`));
    assert.ok(isUrgent("Re: Planning", `Het lukt niet, ik ben nu ook ziek.\n\n${quoted}`));
  });
}

test("an answer below the older mail counts", () => {
  assert.ok(isUrgent("Re: Planning", "Op ma 14 dec 2026 schreef Kantoor:\n> Je planning voor week 51\n\nIk ben verhinderd."));
});

test("a mail that is only passed on is read as a whole", () => {
  assert.ok(isUrgent("Fwd: bericht", "-----Oorspronkelijk bericht-----\nVan: Sam\n\nIk ben ziek."));
  assert.ok(isUrgent("Re: Ziekmelding", ""));
});
