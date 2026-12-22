/**
 * Questions of the two guides. Every other page keeps its own beside its text. A question stands
 * on one page only.
 */
import { site } from "./site";

export type FAQ = { q: string; a: string };

export const hotelPillarFaqs: FAQ[] = [
  {
    q: "Kan ik een kok alleen voor het ontbijt inhuren?",
    a: "Ja. Zet in de aanvraag hoe laat de keuken opengaat, hoeveel gasten u verwacht en of de kok alleen staat. Heeft u een paar ochtenden achter elkaar iemand nodig, vraag dan om dezelfde kok. Dan legt u maar één keer uit waar alles ligt.",
  },
  {
    q: "Hoeveel koks heb ik nodig voor een banket?",
    a: "Dat hangt meer af van de borden dan van de gasten. Tel welke gangen warm zijn en tegelijk de deur uit moeten, en kijk hoeveel er de dag ervoor al klaar kan. Stuur ons uw functieblad, dan kijken wij mee naar het aantal koks en keukenhulpen.",
  },
  {
    q: "Kunnen wij een hele keukenploeg aanvragen in plaats van één chef?",
    a: "Ja. Schrijf per functie hoeveel mensen u zoekt, bijvoorbeeld één sous-chef, drie koks en twee keukenhulpen, en wie van uw eigen ploeg de leiding heeft. Hoe eerder u dat weet, hoe groter de kans dat de hele ploeg rond is.",
  },
  {
    q: "Vult een ingehuurde kok ook onze temperatuurlijsten in?",
    a: "Ja, als u dat bij de start vraagt. Laat zien waar de lijst en de thermometer liggen, en zet erbij wie hij belt als een koeling te warm is. Zo is uw eigen registratie ook compleet op een dag dat uw vaste kok er niet is.",
  },
];

export const payrollPillarFaqs: FAQ[] = [
  {
    q: "Is payroll duurder dan een zzp'er?",
    a: `Vergelijk niet alleen het uurtarief. In ons tarief voor een chef de partie, vanaf €${site.pricing.chefDePartie} per uur excl. btw, zitten loonheffing, premies, vakantiegeld en ziekte al. Een zzp'er moet die kosten zelf in zijn prijs verwerken. Vraag bij allebei wat er nog bij komt.`,
  },
  {
    q: "Ben ik van alle risico's af als ik via een payrollbedrijf inhuur?",
    a: "Nee. Is de chef bij het bureau in dienst, dan hoeft u niet meer te bewijzen dat hij echt zelfstandig is. U blijft wel verantwoordelijk voor de leiding, een veilige werkplek en uw administratie. En u kunt worden aangesproken als het bureau zijn loonheffing of btw niet betaalt.",
  },
  {
    q: "Wie betaalt het loon als de chef ziek wordt?",
    a: "Dat regelt het bureau waar de chef in dienst is, niet u. U betaalt de uren die zijn gewerkt. Wij doen ons best om binnen redelijke tijd een vervanger te vinden; lukt dat niet, dan betaalt u niets voor de uren die uitvallen.",
  },
  {
    q: "Moet ik een kopie van het paspoort van een ingehuurde chef bewaren?",
    a: "Meestal mag dat niet. U controleert het originele identiteitsbewijs en neemt de gegevens over in uw administratie, zonder kopie. Komt de chef van buiten de Europese Economische Ruimte en Zwitserland, dan moet u wel een kopie bewaren, vijf jaar lang.",
  },
  {
    q: "Kan de zzp-kok die nu bij mij werkt in loondienst verder?",
    a: "Dat kan alleen als hij dat zelf wil. Hij krijgt dan loon in plaats van een factuur te sturen, dus bespreek eerst met hem wat dat voor zijn inkomen betekent. Bel ons daarna, dan kijken wij of en hoe het kan. Aan de periode waarin hij als zzp'er werkte, verandert het niets.",
  },
];
