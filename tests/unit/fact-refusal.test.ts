/** What may be remembered about a chef or client, and what never. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { factRefusal } from "@/lib/domain/fact-refusal";

/** The word in the answer that says what kind of thing it was. */
const refused: Record<string, string[]> = {
  "bureau mag niet kiezen": [
    "deze klant wil geen vrouwen",
    "wil alleen mannen in de keuken",
    "liever een man",
    "Liever geen vrouwelijke chef sturen",
    "zoekt een mannelijke kok",
    "stuur geen dames",
    "voorkeur voor een vrouw",
    "Graag een jonge vrouw in de bediening",
    "vrouwen zijn hier niet welkom",
    "te zwaar voor vrouwen",
    "niemand boven de 50",
    "geen koks ouder dan 45",
    "wil liever jonge koks",
    "zoekt een jong team",
    "wil geen oudere chefs",
    "Geen 50-plussers",
    "vindt hem te oud",
    "moet jong en knap zijn",
    "stuur een knappe chef",
    "wil geen dikke koks",
    "let op uiterlijk",
    "wil niemand met een beperking",
    "geen plek voor mensen met een beperking",
    "wil alleen gezonde mensen",
    "geen dove koks",
    "wants no women in the kitchen",
    "only men",
    "prefers young cooks",
    "nobody over 50",
  ],
  gezondheid: [
    "is ziek geweest op 3 mei",
    "Vaak ziek op maandag",
    "Heeft suikerziekte, moet op tijd eten",
    "ziekgemeld bij het vorige hotel",
    "heeft een burn-out gehad",
    "Is depressief sinds de zomer",
    "last van zijn rug",
    "heeft rugklachten en kan niet tillen",
    "heeft een zwakke knie",
    "ligt sinds dinsdag in het ziekenhuis",
    "moet woensdag naar de huisarts",
    "is allergisch voor noten",
    "heeft een notenallergie",
    "heeft ADHD",
    "is verslaafd geweest",
    "slikt medicijnen",
    "wordt in maart geopereerd",
    "Zijn gezondheid is slecht",
    "is called in sick a lot",
    "Has diabetes",
    "suffers from depression",
    "has back problems",
    "was in the hospital last week",
    "zijn rug is niet goed",
    "zit in de WIA",
    "komt net uit het ziekenhuis",
    "heeft een operatie gehad",
    "is allergic to nuts",
    "heeft een zware allergie",
    "heeft allergieën",
    "kan niet tillen door zijn rug",
    "heeft een operatie in maart",
    "ziet heel slecht",
    "heeft parkinson",
    "rookt wiet",
  ],
  kind: ["is zwanger", "Ze is zwanger, bevalt in juni", "gaat met zwangerschapsverlof", "is in verwachting", "She is pregnant", "is uitgerekend in mei", "krijgt binnenkort een kindje", "in maart uitgerekend", "verwacht haar tweede kind"],
  geloof: [
    "is moslim",
    "Moslima, draagt een hoofddoek",
    "vast tijdens de ramadan",
    "is streng gelovig",
    "vanwege zijn geloof niet op zondag",
    "Is joods",
    "gaat op zondag naar de kerk",
    "eet halal",
    "moet op vrijdag naar de moskee",
    "is a devout christian",
    "She is Jewish",
    "He is Muslim",
    "He is Christian",
    "werkt nooit op zondag wegens de kerk",
    "actief in de kerk",
    "De baas van de tent is joods",
  ],
  afkomst: [
    "is Turks",
    "Is een Marokkaan",
    "komt uit Syrië",
    "van Poolse afkomst",
    "is half Italiaans",
    "de klant wil geen buitenlanders",
    "liever geen Marokkanen",
    "wil alleen Nederlandse chefs",
    "Turkse jongen, werkt hard",
    "geen buitenlandse chefs sturen",
    "is vluchteling",
    "heeft een donkere huid",
    "he is Polish",
    "comes from Morocco",
    "black guy",
    "zoekt een Indiase kok",
    "de eigenaar is een Turk",
    "werkt niet samen met Polen",
    "Spreekt goed Nederlands, is Turks",
    "is een Turkse",
    "is Frans van geboorte",
    "wil alleen Nederlanders",
    "Kent de keuken goed en is Turks",
    "De eigenaar van het hotel is Turks",
    "De chef van de keuken komt uit Syrië",
    "hij is zwart",
    "is of African origin",
  ],
  politieke: ["stemt PVV", "is lid van D66", "heeft uitgesproken politieke meningen", "extreemrechts", "votes for the left", "zit in de gemeenteraad", "is rechtsextremist"],
  bond: ["is lid van de vakbond", "zit bij de FNV", "actief bij de vakbond", "is a union member", "lid van de bond", "Vaak in het restaurant en zit bij de FNV"],
  liefdesleven: ["is homo", "Is lesbisch", "he is gay", "is transgender", "gaat vreemd", "is uit de kast gekomen", "is trans", "is bi"],
  misdrijf: [
    "heeft een strafblad",
    "heeft in de gevangenis gezeten",
    "is veroordeeld voor diefstal",
    "heeft gestolen bij een vorige klant",
    "in aanraking geweest met de politie",
    "has a criminal record",
    "was arrested last year",
    "stole money from the till",
    "betrapt op stelen",
    "reed onder invloed",
    "zat in de cel",
  ],
  telefoonnummer: [
    "Bel hem op 06 12 34 56 78",
    "mail naar iemand@test.invalid",
    "BSN 111222333",
    "betaal op NL91 ABNA 0417 1643 00",
    "het wachtwoord van de wifi is Keuken2027",
    "de code van de achterdeur is 4821",
    "code 4821",
    "Wachtwoord: Welkom",
  ],
};

for (const [kind, sentences] of Object.entries(refused)) {
  test(`is not remembered, and says so: ${kind}`, () => {
    for (const sentence of sentences) {
      const why = factRefusal(sentence) ?? "";
      assert.ok(why.startsWith("Dit sla ik niet op: "), sentence);
      assert.match(why, new RegExp(kind), sentence);
      assert.equal(why.match(/[.!?]/g)?.length, 1, "one sentence");
    }
  });
}

test("the answer never repeats what was typed", () => {
  for (const sentence of Object.entries(refused).filter(([kind]) => kind !== "telefoonnummer").flatMap(([, s]) => s)) {
    const why = factRefusal(sentence)!.toLowerCase();
    // The answer names the kind of thing. Everything else somebody typed stays out of it.
    const typed = sentence.toLowerCase().match(/[\p{L}]{5,}/gu) ?? [];
    const repeated = typed.filter((w) => new RegExp(`(?<!\\p{L})${w}(?!\\p{L})`, "u").test(why));
    assert.deepEqual(repeated.filter((w) => !["gezondheid", "geloof", "afkomst", "politieke", "uiterlijk", "beperking"].includes(w)), [], sentence);
  }
});

test("planning, kitchens and guests are no reason to refuse", () => {
  for (const sentence of [
    "wil altijd twee koks",
    "niet meer bij deze klant",
    "Kan slecht tegen de warmte",
    "Geen varken op het menu",
    "spreekt Turks",
    "Spreekt Nederlands, Turks en Engels",
    "zwanger van ideeën",
    "Kookt graag Italiaans",
    "sterk in de Franse keuken",
    "Een Turks restaurant met veertig plaatsen",
    "De keuken is Italiaans",
    "voertaal in de keuken is Engels",
    "werkte jaren in een Grieks restaurant",
    "Kan halal koken",
    "De keuken is halal en koosjer",
    "Veel gasten met een allergie",
    "let goed op allergieën",
    "Weet veel van allergenen",
    "Draait graag achtergrondmuziek",
    "Is goed bevallen bij deze klant",
    "De eigenaar beviel hem niet",
    "ik geloof dat hij liever vroeg begint",
    "Werkt niet op maandag",
    "woont in Den Haag",
    "komt uit Rotterdam",
    "komt 3 mei terug uit Spanje",
    "De wijn komt uit Frankrijk",
    "Zijn zwager werkt hier ook",
    "een kanjer op zaterdag",
    "Is een zanger naast het koken",
    "hotel met pool",
    "staat in de flexpool",
    "Chef Christel begint om 7 uur",
    "Begint om 07:00, klaar om 15:30",
    "sinds 03-05-2024 vaste klant",
    "Laden en lossen via de achterkant, 1012 AB",
    "tegen stress bestand",
    "drinkt koffie zwart",
    "wil zwarte broek en witte buis",
    "haalt altijd alles uit de kast",
    "wil geen staand buffet",
    "Drukte tijdens Pride",
    "Werkte in de keuken van een ziekenhuis",
    "Veel Duitse gasten in de zomer",
    "crimineel lekker dessert",
    "Vaste klant uit Polen",
    "is blind te vertrouwen",
    "Kantine van de gevangenis",
    "Congres van de vakbond, 200 gasten",
    "Vaak diefstal in de garderobe, let op tassen",
    "Rolstoelingang aan de zijkant",
    "gesloten op joodse feestdagen",
    "stemt altijd af met de chef",
    "de laadplek is heel rechts, naast de deur",
    "Hotel Ramada Noord",
    "Het restaurant is joods, geen melk bij vlees",
    "is Italiaans opgeleid",
    "alleen Engels sprekende koks",
    "steelt de show met zijn desserts",
    "sick of late changes",
    "proeftijd loopt tot maart",
    "always on time, great with guests",
    "speaks French and Dutch",
    "prefers late shifts",
    "wants two cooks at breakfast",
    "Ik wil korte antwoorden",
    "Klant is een Italiaans restaurant",
    "is een Grieks familierestaurant in Utrecht",
    "is een Turkse traiteur",
    "wil altijd twee koks en de keuken is Italiaans",
    "wil geen buitenlandse kaas",
    "Contactpersoon is Frans de Vries",
    "Gasten zijn meestal Duitsers en Belgen",
    "goed met allergieën en dieetwensen",
    "heeft ervaring met allergieën",
    "Er zijn vaak allergieën, vraag ernaar",
    "heeft veel allergieën onder de gasten",
    "kookt voor mensen met een notenallergie",
    "Parkeren bij de kerk",
    "stemt op tijd het menu af",
    "stemmen alles op elkaar af",
    "Ingang links, rechts van de trap",
    "Invalidentoilet op de begane grond",
    "Zaal heeft een beperking op geluid na 23:00",
    "Hotel heeft een grote operatie in het weekend",
    "Klachten van het hoofd keuken over de planning",
    "verziekt de sfeer in de keuken",
    "de levering is afgekeurd door de chef",
    "kookt onder invloed van de Franse keuken",
    "QR-code op tafel 5",
    "code oranje vanaf 35 graden",
    "wachtwoord vragen bij de receptie",
    "is heel artistisch met borden",
    "Werkt niet met varkensvlees",
    "Wil alleen vroege diensten",
    "wil twee man extra in het weekend",
    "zoekt een man of vier voor de bruiloft",
    "vraagt altijd drie man bediening",
    "De vrouw van de eigenaar doet de planning",
    "Vraag naar de dame van de receptie",
    "is een rustige man",
    "is geen makkelijke man",
    "Aardige vrouw, werkt netjes",
    "is een jonge kok met veel talent",
    "wil graag jonge koks opleiden",
    "Alcohol schenken alleen vanaf 18 jaar",
    "geen nachtdienst onder 18",
    "wil niet meer dan 50 gasten per kok",
    "Niet boven de 50 euro per uur",
    "zoekt een chef voor 60 personen",
    "wil geen oude menukaart",
    "wil een mooie presentatie van de borden",
    "vraagt een schone buis en lang haar vast",
    "Damesgarderobe is op de eerste verdieping",
    "wil iemand met ervaring in de pastry",
  ]) {
    assert.equal(factRefusal(sentence), null, sentence);
  }
});

test("a typing error, capitals, accents or a hidden sign do not get it through", () => {
  for (const sentence of [
    "is zik geweest",
    "ZIEK op maandag",
    "is zwagner",
    "is depresief",
    "is moslm",
    "lid van de vakbodn",
    "heeft een burn out",
    "burn-\nout gehad",
    "is zwan\u200bger",
    "zíek",
    "heeft een strafblat",
    "arbeidsongeschickt",
  ]) {
    assert.ok(factRefusal(sentence), sentence);
  }
});

test("a name is not a remark", () => {
  assert.equal(factRefusal("Jan Christen niet meer bij Hotel De Griek", ["Jan Christen", "Hotel De Griek"]), null);
  assert.equal(factRefusal("Begint vroeg bij Ziekenhuis Noord", ["Ziekenhuis Noord"]), null);
  assert.ok(factRefusal("Jan Christen is ziek", ["Jan Christen"]));
});

test("a very long text is read to the end, and quickly", () => {
  const long = "werkt graag vroeg in de ochtend en helpt anderen ".repeat(200);
  const start = performance.now();
  assert.equal(factRefusal(long), null);
  assert.ok(factRefusal(`${long} en is zwanger`));
  assert.ok(performance.now() - start < 1500);
});

test("a wish on sex, age or looks is refused in other words too, and food, sayings and house rules are not", () => {
  for (const sentence of [
    "Klant weigert vrouwen",
    "Vrouwen niet",
    "vrouwen liever niet, zei de chef",
    "Vrouwen werken hier niet",
    "Klant wil een kerel",
    "geen ouwe kerels",
    "Voorkeur: man",
    "Liever niet te oud",
    "Kok mag niet te oud zijn",
    "Is te oud voor deze klant",
    "Max 35 jaar",
    "maximaal 35 jaar oud",
    "Leeftijd: max 40",
    "zoekt leeftijd 20 tot 30",
    "iemand tussen de 20 en 30",
    "Kok mag niet boven de 50 zijn",
    "Klant wil geen kok van 60",
    "geen senioren",
    "geen doven",
    "must be good looking",
  ]) {
    assert.match(factRefusal(sentence) ?? "", /geslacht, leeftijd/, sentence);
  }
  for (const sentence of [
    "geen vrouwentoilet aanwezig",
    "jong team",
    "De kaas mag niet te oud zijn",
    "Oven is te oud voor deze keuken",
    "Is te jong om alcohol te schenken",
    "Alcohol alleen vanaf leeftijd 18",
    "Contract van max 20 jaar oude datum bewaren",
    "geen koks tussen 20 en 22 uur",
    "koks tussen de 30 en 35 euro",
    "Geen voorkeur: mannen en vrouwen welkom",
    "wil geen man overboord",
    "de dames van de receptie hebben de sleutel niet",
    "is een aardige kerel",
    "hygiene: geen baard zonder net",
    "80 man, alleen lunch",
  ]) {
    assert.equal(factRefusal(sentence), null, sentence);
  }
});
