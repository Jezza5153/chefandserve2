import type { Metadata } from "next";
import Link from "next/link";
import { ServicePage } from "@/components/ServicePage";
import type { FAQ } from "@/lib/faqs";
import { site } from "@/lib/site";

const SLUG = "premium-kok-inhuren-hotel-restaurant";
const TITLE = "Premium kok inhuren voor fine dining";
const DESCRIPTION =
  "Een proeverijmenu vraagt een vaste hand en timing, een besloten diner een kok die alles zelf regelt. Dit spreekt u af voor de eerste gang.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: `/${SLUG}` },
};

const faqs: FAQ[] = [
  {
    q: "Kan de kok eerst een proefdienst draaien?",
    a: "Vraag het bij uw aanvraag. Het best werkt een gewone dienst een paar dagen eerder: de kok leert de borden kennen en u ziet hoe hij werkt. U betaalt die dienst zoals elke andere.",
  },
  {
    q: "Wie doet de inkoop voor een besloten diner?",
    a: "Dat spreekt u vooraf af. Doet de kok de inkoop, zet dan in de opdracht wat het per gast mag kosten en hoeveel tijd ervoor is, want die uren tellen mee. Koopt u zelf in, vraag de kok dan om een lijst met hoeveelheden.",
  },
  {
    q: "Kan er ook iemand mee voor de bediening?",
    a: "Ja. Kies in het formulier de kok en schrijf in de toelichting dat u ook bediening zoekt, met het aantal gasten en gangen en of er wijn bij wordt geschonken. Zo weten beiden vooraf wie de borden uitloopt en wie met de gasten praat.",
  },
];

export default function Page() {
  return (
    <ServicePage
      data={{
        slug: SLUG,
        heroImage: "/images/hotel-banquet.jpg",
        heroEyebrow: "Premium kok inhuren",
        title: "Premium kok inhuren voor fine dining en private dining",
        breadcrumbLabel: "Premium kok inhuren",
        description: DESCRIPTION,
        intro: (
          <p>
            In een keuken op niveau is goed kunnen koken niet genoeg. De kok moet úw bord maken, veertig
            keer achter elkaar hetzelfde. Hoe goed dat gaat, hangt voor een groot deel af van wat u hem
            vooraf geeft.
          </p>
        ),
        body: (
          <>
            <h2>Fine dining: één post, en die goed</h2>
            <p>
              Zet een nieuwe kok op één post en laat hem daar de hele avond. Stuur een paar dagen
              eerder de recepten met gewichten, een foto van elk bord en de garing die u wilt. Leg er
              één voorbeeldbord naast voor de service begint. Dan praat u over het bord en niet over
              smaak.
            </p>
            <p>
              Schrijf in uw aanvraag welke technieken op de post nodig zijn, bijvoorbeeld saus
              monteren, vis à la minute of werken met temperatuur en vacuüm. Dat zegt ons meer dan “op
              sterrenniveau”.
            </p>

            <h2>Proeverijmenu: reken in borden</h2>
            <p>
              Zeven gangen voor veertig gasten zijn 280 borden op één avond. Of dat past, hangt af van
              het tempo. Geef de kok daarom vier dingen:
            </p>
            <ul>
              <li>het aantal gangen, met amuses en kaas erbij;</li>
              <li>de tijd tussen twee gangen, en of er een tweede zitting is;</li>
              <li>welke gangen vooraf op het bord kunnen en welke niet;</li>
              <li>per gang wat iemand krijgt die vegetarisch eet of een allergie heeft.</li>
            </ul>
            <p>
              Sla dat laatste niet over. Eén gast met een notenallergie is bij zeven gangen zeven keer
              opletten.
            </p>

            <h2>Private dining: een keuken die er misschien niet is</h2>
            <p>
              Een diner voor twaalf in een boardroom of een suite lijkt klein. Toch doet de kok daar
              alles: uitpakken, koken, opmaken, uitleggen en weer inpakken. Loop dit na voordat u een
              menu kiest:
            </p>
            <ul>
              <li>Waar kookt hij op, en hoeveel stopcontacten zitten op een eigen groep?</li>
              <li>Is er koeling, een oven, afzuiging en water in de buurt?</li>
              <li>Staan er borden en glazen voor alle gangen, of wordt er tussendoor afgewassen?</li>
              <li>Hoe laat mag hij naar binnen, en hoe laat moet alles weg zijn?</li>
            </ul>
            <p>
              Ontbreekt er veel, kies dan gerechten die koud of op kamertemperatuur kunnen. Een tweede kok
              helpt niet als er maar één kookplaat is.
            </p>

            <h2>Welk niveau vraagt u?</h2>
            <p>
              Voor een post in een bestaande brigade vraagt u een chef de partie of sous-chef met
              ervaring in dit soort keukens. Moet iemand het menu maken en de avond dragen, dan is het
              werk voor een chef de cuisine. Voor een executive chef maken wij een prijs per opdracht.
              Gaat het om een gewone avond, dan leest u{" "}
              <Link href="/kok-inhuren-amsterdam">hier welke kok daarbij past</Link>.
            </p>
          </>
        ),
        offers: [
          { name: "Sous-chef", pricePerHour: site.pricing.sousChef },
          { name: "Chef de cuisine", pricePerHour: site.pricing.chefDeCuisine },
          { name: "Executive chef" },
        ],
        faqHeading: "Vragen over fine dining en besloten diners",
        faqs,
        cta: {
          heading: "Wat staat er op het bord?",
          body: "Schrijf in het formulier het aantal gasten en gangen, en wat er in de keuken staat. Uw menu mag u ook mailen. Bellen kan ook.",
        },
      }}
    />
  );
}
