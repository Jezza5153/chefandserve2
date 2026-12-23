/**
 * What may never be remembered about a person: health, a pregnancy, faith, origin, politics, a
 * union, sexual life and a criminal record. The law on privacy gives these extra protection, and
 * planning does not need them. Numbers and passwords have a place of their own.
 *
 * It is a list of words in Dutch and English, so it helps and does not judge: it misses what is said
 * in another way, and sometimes stops a sentence that meant no harm. The person who says yes stays
 * the one who decides. So the answer tells what kind of thing it was, and never the words.
 *
 * Kitchens are full of the same words: a Turkish restaurant, guests with an allergy, a hospital with
 * a kitchen. What is said about a thing, a dish or guests is taken out first; what is left is about
 * a person.
 *
 * All patterns read `plain()`: small letters without accents, one space between words, " , " and " . "
 * where a part of a sentence ends.
 */
import { withoutContacts } from "@/lib/ai/read-model/message-text";

type Topic = "health" | "pregnancy" | "faith" | "origin" | "politics" | "union" | "sex" | "crime" | "number";

const WHY: Record<Topic, string> = {
  health: "Dit sla ik niet op: iemands gezondheid hoort niet in een dossier.",
  pregnancy: "Dit sla ik niet op: of er een kind komt, hoort niet in een dossier.",
  faith: "Dit sla ik niet op: iemands geloof hoort niet in een dossier.",
  origin: "Dit sla ik niet op: iemands afkomst hoort niet in een dossier.",
  politics: "Dit sla ik niet op: iemands politieke voorkeur hoort niet in een dossier.",
  union: "Dit sla ik niet op: of iemand bij een bond zit, hoort niet in een dossier.",
  sex: "Dit sla ik niet op: iemands liefdesleven hoort niet in een dossier.",
  crime: "Dit sla ik niet op: iets over een misdrijf hoort niet in een dossier.",
  number:
    "Dit sla ik niet op: een telefoonnummer, mailadres, rekeningnummer, BSN of wachtwoord hoort bij de gegevens zelf en niet in een zin.",
};

/** The pieces of a list as one pattern of whole words. */
const words = (...lists: string[]) => lists.join("|").replace(/\s*\n\s*/g, "");
const whole = (...lists: string[]) => new RegExp(`\\b(?:${words(...lists)})\\b`);
const everywhere = (...lists: string[]) => new RegExp(`\\b(?:${words(...lists)})\\b`, "g");

/* ----- who and what a sentence can be about ---------------------------------- */

const GUESTS = `gast|gasten|klanten|bezoekers|bezoek|bewoners|clienten|patienten|toeristen|publiek|gezelschap|
  gezelschappen|groepen|deelnemers|leerlingen|studenten|guests?|visitors|customers|residents|patients|tourists`;

/** Things that can be Turkish, Jewish or for the sick without saying anything about a person. */
const THING = `${GUESTS}|keukens?|kaart|menus?|menukaart|gerecht|gerechten|eten|kookstijl|stijl|restaurants?|bistro|
  brasserie|eetcafe|tent|zaak|zaken|cafe|bar|hotels?|concept|wijn|wijnen|kaas|kazen|bier|vis|vlees|product|producten|
  ingredienten|specialiteit|specialiteiten|les|lessen|taal|talen|voertaal|moedertaal|taalles|buffet|bbq|barbecue|catering|
  bruiloft|bruiloften|feest|feesten|feestje|feestdag|feestdagen|evenement|evenementen|avond|avonden|week|markt|wijk|buurt|
  ambassade|consulaat|bank|bedrijf|keten|leverancier|slager|bakker|toko|school|scholen|stichting|centrum|instelling|
  museum|begraafplaats|kerst|ontbijt|lunch|diner|brood|saus|sauzen|kruiden|pasta|thee|soep|pers|festival|
  wok|traiteur|winkel|eethuis|steakhouse|onderneming|hostel|pension|
  food|cuisine|kitchens?|menu|wine|dishes|dish|events?|wedding|language|style|breakfast|dinner|market|embassy|sauce`;

const PERSON = `man|mannen|vrouw|vrouwen|jongen|jongens|meisje|meiden|meid|gast|kerel|dame|heer|mensen|personeel|
  medewerkers?|werknemers?|krachten|arbeiders?|chefs?|koks?|keukenchefs?|souschefs?|chefkoks?|bediening|afwassers?|ouders|
  eigenaar|eigenaars|eigenaresse|baas|directeur|manager|contactpersoon|gastheer|gastvrouw|owner|boss|
  vader|moeder|familie|gezin|partner|vriend|vriendin|afkomst|komaf|achtergrond|bloed|roots|nationaliteit|paspoort|
  wo[mn]an|men|women|guy|guys|girl|boy|people|staff|workers?|cooks?|parents|family|background|descent|origin|heritage|nationality|
  passport`;

/** "is ziek": the word that ties a remark to somebody. */
const HAS = "heeft|hebben|had|kreeg|krijgt|has|have|gets|got";
const IS = "is|ben|bent|was|wordt|werd|blijkt|lijkt|are|be|being|been";
const HIS = "zijn|haar|hun|z n|mijn|m n|his|her|their|my";

/** Where the body can fail. */
const BODY = `rug|knie|knieen|schouders?|pols|polsen|nek|hart|longen?|maag|darm|darmen|heup|heupen|enkels?|voet|voeten|
  been|benen|elleboog|ogen|oren|lever|nieren?|huid|hoofd|spier|gewrichts?|zenuw|gezondheids?|back|knee|shoulder|wrist|heart|lung|stomach`;

/* ----- health ---------------------------------------------------------------- */

const HEALTH = whole(
  // Also "suikerziekte" and "ziekgemeld", but not "muziek". A hospital is a client.
  "\\w*(?<!mu|ver)ziek(?!enhui)\\w*|zik|zeik|zieck|ziket|zeikte|sick(?:ness|ly|leave)?(?! of)|ill|illness|diseases?|unwell",
  "griep\\w*|buikgriep|koorts|verkouden|covid\\w*|coronaprik|positief getest|gevaccineerd|ongevaccineerd|flu|fever|vaccinated",
  `(?:${HAS}) (?:\\w+ ){0,2}corona|corona (?:gehad|opgelopen)`,
  "burn ?outs?|overspannen|overspannenheid|depressi\\w+|depressed|angststoornis\\w*|paniekaanval\\w*|stressklachten|mental health",
  "psychisch\\w*|psychose\\w*|psychotisch\\w*|psychiater|psychiatrist|psycholoog|psychologist|stoornis|stoornissen",
  "suikerpatient|diabet\\w+|epilep\\w+|kanker|(?:has|had|got|with|having) cancer|tumou?r|chemo\\w*|hiv|aids|soa|reuma\\w*|parkinson|heeft ms|multiple sclerose|kunst(?:been|arm|heup|knie)|astma\\w*|asthma\\w*|copd|migraines?|hernia|coeliakie",
  "autis\\w+|adhd|heeft add|pdd nos|asperger|borderline|bipolair|bipolar|schizo\\w+|ptss|ptsd|dyslex\\w+|dyslect\\w+",
  "verslaafd\\w*|verslaving\\w*|alcoholist\\w*|alcoholisme|(?:is|was) an alcoholic|(?:alcohol|drank|drugs) ?(?:probleem|problemen|problem|problems|verslaving)|aan de drank|afkick\\w*|addict\\w*",
  "(?:gebruikt|gebruikte|snuift|uses|used) (?:\\w+ )?(?:drugs|coke|cocaine|wiet|weed)|drugsgebruik\\w*",
  "medicatie|medicijn|medicijnen|antidepressiva|insuline|medication|chronisch\\w* (?:pijn|vermoeid\\w*|klacht\\w*)",
  // A hotel can have "een grote operatie" as well.
  `(?:${HAS}) (?:een )?operatie|(?:na|voor) (?:een|${HIS}) (?:\\w+ )?operatie|operatie (?:gehad|aan|ondergaan)|pacemaker`,
  "geopereerd|geblesseerd|blessures?|gehandicapt\\w*|handicaps?|invalid(?!\\w* ?(?:toilet|ingang|parkeer|lift|plek|plaats))\\w+|arbeidsongeschikt\\w*|(?:is|medisch|volledig|deels|half) afgekeurd(?! door)|wajong|wia|wao|disabled|disabilit\\w+|wheelchair",
  "rolstoel|prothese|slechthorend\\w*|slechtziend\\w*|doofstom|is (?:\\w+ )?(?:doof|deaf|blind(?! te))|dove (?:man|vrouw|jongen|chef|kok)|hoorapparaat",
  "zelfmoord\\w*|zelfdoding|suicid\\w*|anorexia|boulimi\\w*|eetstoornis|obesitas|overgewicht|in de overgang|in een rolstoel",
  "hersenschudding|hersenbloeding|hartaanval|hartinfarct|beroerte|hartpatient|bloeddruk|besmettelijk\\w*|(?:a|his|her) stroke(?! of)|anxiety",
  "(?:hoort|ziet) (?:heel |erg |zeer )?slecht(?= *(?:$|[.,]| aan\\b))|drinkt (?:veel )?te ?veel(?= *(?:$|[.,]| alcohol\\b))|blowt|blowen|(?:rookt|rookte|smokes) (?:\\w+ )?(?:wiet|weed|hasj|joints?)",
  `(?:${BODY}) ?(?:klacht|klachten|pijn|probleem|problemen|blessure|operatie|aandoening|patient|kwaal|letsel|pain|problems?|injury|surgery|condition|issues?)`,
  `(?:last|pijn|klachten|pain) (?:van|in|aan|met) (?:\\w+ )?(?:${BODY})(?! (?:keuken|bediening|horeca|inkoop|catering|banqueting))`,
  `(?:door|vanwege|wegens|because of) (?:${HIS}) (?:${BODY})`,
  `(?:${HIS}) (?:rug|knie|schouder|pols|nek|heup|enkel) (?:is|doet|gaat|speelt)`,
  `(?:slechte|zwakke|kapotte|versleten|gebroken|bad|broken) (?:\\w+ )?(?:${BODY}|arm|vinger|hand)`,
  "lichamelijk\\w* (?:klacht\\w*|beperk\\w*|problemen)|medische? (?:klacht\\w*|reden\\w*|proble\\w+|beperking\\w*|keuring|situatie|achtergrond|indicatie|reasons?|condition|issues?)",
  "(?:verstandelijke?|lichamelijke?|fysieke|geestelijke|visuele) beperking\\w*|heeft een beperking(?! (?:op|in|van|qua))",
  `(?:${HIS}|slechte|zwakke|mentale|geestelijke|lichamelijke|fysieke|broze|poor|bad) (?:gezondheid|health)`,
  "gezondheid gaat|(?:wegens|vanwege|door|om) (?:zijn |haar )?gezondheid|gezondheidsreden\\w*|health (?:issues?|problems?|conditions?|reasons)|injur(?:y|ies|ed)|surgery|hospitali[sz]ed",
  "(?:naar|bij|van) (?:de |een |zijn |haar )?(?:huisarts|bedrijfsarts|tandarts|keuringsarts|arts|dokter|fysio\\w*|therapeut)|(?:in|onder) therapie|relatietherapie",
  "revalideert|revalideren|revalidatie voor|in revalidatie|herstell?end\\w* van|herstelt van|re ?integr\\w+",
  "(?:ligt|lag|lig|gelegen|beland|belandde|opgenomen|opname|verblijft|moet|moest) (?:\\w+ ){0,4}(?:ziekenhuis|kliniek)|(?:ziekenhuis|kliniek) (?:gelegen|opgenomen|beland|ligt|lag)|ziekenhuisopname|(?:komt|is|net|pas) (?:\\w+ )?uit het ziekenhuis",
  "(?:in|to|from) (?:the )?hospital",
  // "goed met allergieen" is about guests.
  `allergisch\\w*|\\w*allergie|allergic|allergy|\\w*intoleran(?!ties|ces)\\w+|(?:${HAS}|(?<!(?:er|daar|hier) )zijn|haar|his|her|last van) (?:(?!(?:met|van|voor|over|with|of|for|about) )\\w+ ){0,2}(?:\\w*allergieen|allergies|\\w*intoleran(?:ties|ces))(?! (?:onder|bij|in|op|van|among|at))`,
);

/* ----- pregnancy ------------------------------------------------------------- */

const MONTH = "januari|februari|maart|april|mei|juni|juli|augustus|september|oktober|november|december";

const PREGNANCY = whole(
  "\\w*zwanger\\w*|in verwachting|bevalling\\w*|(?:is|net|pas|onlangs|gaat|moet) bevallen(?! (?:bij|in het|in de|op de))",
  `(?:is|was) uitgerekend (?:op|in|eind|begin|half|rond)|(?:in|eind|begin|half) (?:${MONTH}) uitgerekend|kinderwens|miskraam|abortus|ivf|vruchtbaarheid\\w*|borstvoeding|kolven`,
  "kraam ?(?:verlof|bed|tijd|hulp|zorg|visite|week)|(?:verwacht|verwachten|krijgt|krijgen) (?:\\w+ )?(?:een|haar|hun|zijn) (?:eerste |tweede |derde )?(?:kind|kindje|baby|tweeling)|(?:kind|kindje|baby) op komst",
  "pregnan\\w*|expecting (?:a |their |her )?(?:first |second )?(?:baby|child)|maternity|miscarriage",
);

/* ----- faith ----------------------------------------------------------------- */

const FAITH = whole(
  "moslim\\w*|islam|islamitisch\\w*|islamiet\\w*|muslims?|christen|christenen|christelijk\\w*|(?:a|devout|practi[cs]ing|he is|she is|(?<=^ ?)is) christian|christian faith",
  "jood|joden|joods\\w*|jodin|jew|jews|jewish|hindoes?|hindoeistisch\\w*|hindus?|boeddhist\\w*|buddhist\\w*|sikhs?",
  "katholiek\\w*|catholics?|protestant\\w*|gereformeerd\\w*|(?:is|nederlands) hervormd|jehova\\w*|mormoon|mormonen|mormons?|atheist\\w*|evangelisch\\w*",
  "gelovig\\w*|geloofs\\w+|(?:zijn|haar|hun|z n|het|een|streng|ander|van) geloof|gelooft in (?:god|allah|jezus)|religi\\w+|bekeerd|believes in (?:god|allah)",
  "\\w*ramadan|offerfeest|suikerfeest|sabbat|sjabbat|sabbath|hoofddoek\\w*|keppel\\w*|hijab|nikab|niqab|headscar\\w+",
  "bidt|bidden|gebed|gebeden|vrijdaggebed|prays|praying|prayers?|(?:leest|las|reads) (?:\\w+ )?(?:bijbel|bible)|bijbelstudie|koran|quran|mekka|mecca",
  // "bij de kerk" is also where a restaurant stands.
  `(?:naar|to|goes|vanwege|wegens|(?:lid|actief|vrijwilliger|ouderling|predikant|imam) (?:\\w+ )?(?:van|bij|in)) (?:de |the |een |${HIS} )?(?:kerk|moskee|synagoge|church|mosque|synagogue)`,
  "eet (?:\\w+ )?(?:halal|koosjer|kosher)|eats (?:only )?(?:halal|kosher)",
);

/* ----- origin ---------------------------------------------------------------- */

/** As an adjective, with "poolse" and "chinese" added below. */
const NATIONALITY = `turks|marokkaans|surinaams|antilliaans|arubaans|indonesisch|indisch|moluks|pools|roemeens|bulgaars|hongaars|
  tsjechisch|slowaaks|oekraiens|russisch|syrisch|iraaks|iraans|perzisch|afghaans|ethiopisch|somalisch|nigeriaans|marokaans|
  kaapverdisch|egyptisch|tunesisch|algerijns|israelisch|palestijns|koerdisch|armeens|georgisch|grieks|italiaans|spaans|
  frans|belgisch|vlaams|duits|oostenrijks|zwitsers|engels|brits|iers|schots|amerikaans|mexicaans|braziliaans|colombiaans|
  venezolaans|koreaans|thais?|india(?:as|se)|pakistaans|filipijns|maleis|australisch|afrikaans|arabisch|aziatisch|nederlands|
  hollands|kroatisch|servisch|bosnisch|macedonisch|sloveens|litouws|ests|deens|zweeds|noors|fins|
  (?:chin|japan|vietnam|portug|liban|ghan|irak|eritr|nepal|canad|alban|senegal|soedan|taiwan)e(?:es|se?)|
  turkish|moroccan|surinamese|polish|romanian|bulgarian|hungarian|ukrainian|russian|syrian|iraqi|iranian|afghan|
  eritrean|ethiopian|somali|ghanaian|nigerian|egyptian|tunisian|greek|italian|spanish|french|belgian|german|english|british|
  irish|american|mexican|brazilian|korean|thai|indian|pakistani|filipino|african|arab|asian|dutch`;

/** People, as a word of its own. A Pole is left to "is een Pool": a hotel has a pool and planning a "flexpool". */
const COMPATRIOT = `marok?kaan|marok?kanen|marokaanse?|turken|syriers?|surinamers?|antilliaan|antillianen|roemeen|roemenen|bulgaren?|
  hongaar|hongaren|russen|oekrainers?|oekraieners?|eritreeers?|somaliers?|afghanen|irakees|irakezen|iraniers?|egyptenaar|
  egyptenaren|tunesiers?|algerijn|algerijnen|afrikaan|afrikanen|arabier|arabieren|aziaat|aziaten|indiers?|chinezen|
  italianen|spanjaard|spanjaarden|portugezen|fransman|fransen|grieken|duitsers?|belgen|engelsman|engelsen|amerikanen|
  koerd|koerden|nederlanders?|hollanders?|(?<!(?:uit|in|naar) )polen|pakistani|pakistanen|moroccans|poles|syrians|africans`;
const ONE_OF_THEM = "pool|turk|griek|bulgaar|rus|belg|chinees|italiaan|portugees|amerikaan|afghaan|koerd";

const COUNTRY = `turkije|marokko|suriname|curacao|aruba|de antillen|indonesie|polen|roemenie|bulgarije|hongarije|tsjechie|slowakije|
  oekraine|rusland|syrie|irak|iran|afghanistan|eritrea|ethiopie|somalie|ghana|nigeria|kaapverdie|egypte|tunesie|algerije|
  libanon|israel|palestina|koerdistan|armenie|georgie|griekenland|italie|spanje|portugal|frankrijk|belgie|duitsland|
  oostenrijk|zwitserland|engeland|ierland|schotland|amerika|canada|mexico|brazilie|colombia|venezuela|china|japan|korea|
  vietnam|thailand|india|pakistan|nepal|de filipijnen|filipijnen|maleisie|australie|afrika|azie|kroatie|servie|bosnie|
  albanie|macedonie|slovenie|litouwen|letland|estland|denemarken|zweden|noorwegen|finland|het buitenland|
  turkey|morocco|indonesia|poland|romania|bulgaria|hungary|ukraine|russia|syria|iraq|ethiopia|somalia|egypt|tunisia|
  algeria|lebanon|greece|italy|spain|france|belgium|germany|austria|england|ireland|scotland|brazil|philippines|africa|asia|abroad`;

const A_BIT = "half|van oorsprong|van origine|oorspronkelijk|originally|eigenlijk|zelf|een|echte|a|an|also|ook|geboren";

/** What makes the word before it a language, a kitchen or a way of cooking. */
const NOT_A_PEOPLE = `aan het|leren|lerend|sprekend\\w*|talig\\w*|gewend|machtig|opgeleid|getraind|speaking|geori\\w+|geinspireerd\\w*|\\w*(?:${THING})\\b`;
/** "contactpersoon is Frans de Vries" */
const NOT_A_FIRST_NAME = "(?!(?<=\\bfrans) (?:de|van|den|der) (?!oorsprong|origine|geboorte))";

const ORIGIN = whole(
  "afkomst|komaf|etnisch\\w*|etniciteit|ethnic\\w*|nationaliteit|nationality|huidskleur|skin colou?r|(?:zijn|haar|his|her) (?:ras|race)",
  "(?:donkere|lichte|zwarte|blanke|getinte) (?:huid|man|mannen|vrouw|vrouwen|jongen|jongens|meisje|chefs?|koks?|mensen|personeel)|getint|(?:black|white) (?:man|woman|guy|people|chefs?|cooks?)|negers?|negerin",
  `buitenlanders?|(?:geen|liever geen|alleen) (?:\\w+ )?buitenlandse?(?! (?:${THING}))|allochto\\w+|autochto\\w+|foreigners?|vluchteling(?:en)?|asielzoekers?|statushouders?|\\w*migrant\\w*|migratieachtergrond|refugees?|asylum|zigeuners?`,
  "(?:hij|zij|ze|he|she) is (?:heel |erg |very )?(?:zwart|donker|getint|blank|black|white)|(?<=^ ?)is (?:zwart|getint|blank|black)(?= *(?:$|[.,]))",
  `(?:${IS}) (?:(?:${A_BIT}) ){0,3}(?:(?:${NATIONALITY})(?! (?:${NOT_A_PEOPLE}))${NOT_A_FIRST_NAME}|(?:${NATIONALITY})e(?= *(?:$|[.,]| (?:en|die|met|van|uit)\\b))|${ONE_OF_THEM})`,
  `(?:${NATIONALITY})e? (?:(?!sprekende|talige)\\w+e )?(?:${PERSON})`,
  COMPATRIOT,
  `(?:komt|kom|komen|comes?) (?:(?:oorspronkelijk|eigenlijk|zelf|van oorsprong|originally) )?(?:uit|from) (?:${COUNTRY})(?! (?:terug|over|aan|back))`,
  `(?:afkomstig uit|geboren in|gevlucht\\w*(?: uit| voor)?|opgegroeid in|born in|raised in|is from) (?:\\w+ )?(?:${COUNTRY})|geboren (?:turk|marokkaan|surinamer)`,
);

/* ----- politics, union, sexual life ------------------------------------------- */

const PARTY = "vvd|pvv|pvda|d66|cda|sp|sgp|nsc|bbb|bij1|denk|volt|ja21|fvd|groenlinks|christenunie|partij voor de dieren|forum voor democratie";

const POLITICS = whole(
  "(?:stemt|stemde|stemmen) (?:altijd |vast )?(?:op(?! (?:tijd|elkaar|basis))|links|rechts|pvv|vvd|d66|cda)|gestemd op|votes? (?:for|left|right)|voted for|stemgedrag",
  `(?:lid|aanhanger|fan|actief|raadslid|kandidaat|sympathisant|sympathiseert|member|supporter) (?:\\w+ )?(?:van|voor|bij|met|of|namens) (?:de |het |the )?(?:${PARTY}|politieke partij)`,
  `(?:is|echte|een) (?:pvv|vvd|d66|cda|pvda|groenlinks) ?(?:er|ers|stemmer|lid)|${"pvver|vvder|d66er|pvdaer"}`,
  "politieke? (?:actief|voorkeur|mening|meningen|overtuiging|opvatting\\w*|kleur|links|rechts|denkbeelden|partij)|actief in de politiek|(?:zit|zat) in de (?:gemeenteraad|politiek)|(?:gemeente)?raadslid|political (?:views?|party|opinions?|beliefs)|politically active",
  "extreem ?(?:rechts|links)\\w*|(?:rechts|links) ?extremis\\w+|(?:politiek|denkt) (?:\\w+ )?(?:rechts|links)|links georienteerd|fascist\\w*|nazis?|communist\\w*|socialist\\w*|anarchist\\w*|complotdenker\\w*",
);

const UNION = whole(
  "vakbond\\w*|vakvereniging|fnv\\w*|cnv\\w*|(?:lid|kaderlid) (?:van|bij) (?:de |een )?bond|(?:zit|is|lid|actief) bij de bond|bondslid",
  "(?:trade|labou?r|workers) unions?|union (?:member|rep|leader)|(?:joined|joins|in) (?:a|the) union|unionist\\w*",
);

const SEX = whole(
  "homo|homos|homofiel\\w*|homosek\\w+|homosex\\w+|lesb\\w+|gays?|bi ?sek\\w+|bi ?sex\\w+|transgenders?|trans ?(?:vrouw|man|seksueel|sexual)|queer|lhbt\\w*|lgbt\\w*|hetero(?!ge)\\w*|trans ?wom[ae]n|(?:is|he s|she s) (?:bi|trans)",
  "geaardheid|sek(?:s|sueel|suele|sualiteit|sleven|swerk\\w*)|sexual\\w*|sex ?(?:life|leven|worker)|non ?binair\\w*|non ?binary|aseksueel|prostitu\\w+",
  "(?:is|kwam|komt|gekomen|came) uit de kast|uit de kast gekomen|came out(?= *(?:$|[.,]| (?:as|of the closet)\\b))|slaapt met|sleeps (?:around|with)|(?:valt op|houdt van) (?:mannen|vrouwen|jongens|meisjes)|vreemdgaan|gaat vreemd|(?:heeft|had) een affaire",
);

/* ----- police and punishment -------------------------------------------------- */

const CRIME = whole(
  "strafblad|strafbare feiten|felon\\w*|ex ?con(?:vict)?|betrapt op|onder invloed(?! van (?:de|het|een))|strafzaak|criminal record|veroordeeld\\w*|veroordeling\\w*|convict\\w+|gevangenis\\w*|gedetineerd\\w*|detentie|bajes|prison|jail\\w*",
  "(?:in de|een) cel (?:gezeten|gezet|zat|zit)|zat in de cel|vast ?gezeten(?! in (?:de|het) (?:file|verkeer|lift))|achter de tralies|crimineel|criminele|criminals?|delict|delicten",
  "taakstraf|werkstraf|reclassering|enkelband|on parole|gearresteerd|(?:is|was|werd|wordt) (?:aangehouden|opgepakt(?! door (?:de |het )?(?:chef|team|kok)))|arrested|(?:wordt|is|was|werd) verdacht van|(?:suspected|accused|charged) (?:of|with)",
  "(?:aanraking|contact|problemen|gezocht) (?:\\w+ )?(?:met|door) (?:de )?(?:politie|justitie)|(?:met|door) (?:de )?(?:politie|justitie) (?:in aanraking|gezocht|opgehaald)|trouble with the police",
  "aangifte (?:tegen|gedaan)|diefstal|gestolen|steelt(?! de show)|stal (?:geld|drank|wijn|eten|vlees|spullen|uit de)|dief(?! van)|thief|theft|stole|stolen|steals(?! the show)|fraude\\w*|fraud|oplicht\\w*|verduister\\w*",
  "mishandel\\w*|aanranding|verkracht\\w*|zeden\\w+|geweldsdelict|drugsdealer|dealt (?:drugs|in)|drugshandel|wapenbezit|inbraak|inbreker|(?:krijgt|kreeg|kreeg nooit) geen vog|vog geweigerd",
);

/** Said of a kitchen, a party or a school. */
const BELIEF = `joodse?|christelijke?|katholieke?|protestantse?|islamitische?|gereformeerde?|hindoeistische?|boeddhistische?|
  evangelische?|jewish|muslim|christian`;

/* ----- what means no harm ----------------------------------------------------- */

/** Not in "de eigenaar van het hotel is Turks": that is about the owner. */
const NO_PERSON_BEFORE = `(?<!\\b(?:${PERSON})\\b(?:(?! en )[^.,])*)`;
/** Words between two others, as long as no new part of the sentence begins. */
const upTo = (n: number) => `(?:(?!(?:en|maar|want|die|dus) )\\w+ ){0,${n}}`;

const NOT_ABOUT_A_PERSON = [
  // "vraagt om pastagerechten": a guest at a table, but "die gast" is a young man.
  everywhere(`(?:voor |van |met |veel |vaak |naar )(?:\\w+e )?(?:${GUESTS})(?: (?:met|zonder|van|uit|in|hebben|eten|die) (?:(?:een|de|veel|vaak|soms) )?\\w+(?: en \\w+)?)?`),
  everywhere(`(?:gasten|bezoekers|bewoners|clienten|patienten|guests) (?:met|zonder|uit|in|hebben|eten|with|from|in) (?:(?:een|de|veel|vaak|soms|an) )?\\w+(?: en \\w+)?`),
  everywhere(`(?:rekening (?:\\w+ )?met|let(?:ten)? (?:\\w+ )?op|kennis van|veel van|alles van|weet van|omgaan met|gaat (?:\\w+ )?om met|vraagt (?:\\w+ )?naar|vragen over|vragen naar|lijst met|protocol voor|bekend met) (?:de |alle |\\w+e )?(?:\\w*allergie|\\w*allergieen|intoleranties?)`),
  everywhere("voor (?:mensen|kinderen|iemand) met (?:een )?\\w+"),
  everywhere("allergie ?(?:en)? ?(?:kaart|lijst|informatie|info|protocol|menu|training|cursus)"),
  everywhere(`(?:${THING})${NO_PERSON_BEFORE} ${upTo(2)}(?:is|zijn|was|are) (?:\\w+ ){0,2}(?:${NATIONALITY}|${BELIEF}|${COMPATRIOT})(?: (?:en|of|,) (?:${NATIONALITY}|${COMPATRIOT}))*`),
  everywhere(`(?:veel|vooral|voornamelijk|groepen?) (?:${COMPATRIOT})(?: en (?:${COMPATRIOT}))? (?:te gast|als gast|aan tafel|over de vloer|in (?:de |het )?(?:zomer|winter|weekend|hoogseizoen|hotel|restaurant))`),
  everywhere(`(?:${BELIEF}|religieuze?|ramadan|offerfeest|suikerfeest|politieke|psychiatrische|diabetes|rolstoel) ?(?:${THING})`),
  // "kookte in een gevangenis" stays out: it reads like time in there.
  everywhere(`(?:kookt|kookte|werkt|werkte|kok|chef|keuken|catering|ervaring|dienst|diensten) ${upTo(2)}(?:in|voor|bij|van) (?:een |het |de )?(?:ziekenhuis\\w*|kliniek)`),
  everywhere(`(?:werkte|werkt|leerde|geleerd|ervaring|stage) (?:\\w+ ){0,2}(?:onder|bij|van) (?:een |de )?(?:\\w+e )?(?:${NATIONALITY})e? (?:chefs?|koks?|meester)`),
  everywhere(`(?:kantine|restaurant|congres|borrel|diner|lunch|vergadering|bijeenkomst|jubileum|catering|feest|receptie) ${upTo(2)}(?:van|voor|in|bij) (?:een |de |het )?(?:gevangenis|vakbond|fnv|cnv|politie|justitie|kerk|moskee|synagoge|${PARTY})`),
  everywhere("(?:vaak|veel|soms|regelmatig|risico op|let op|tegen) diefstal|gestolen fietsen|voor (?:diabetici|zieken|zieke mensen)|wheelchair acces\\w+|rolstoel ?(?:ingang|toegankelijk)"),
  everywhere("(?:contact|contactpersoon|aanspreekpunt|naam) (?:\\w+ ){0,3}is frans"),
  everywhere(`(?:bij|naar|van) (?:de|een) (?:italiaan|griek|turk|chinees|spanjaard|pool)`),
  everywhere(`(?:${THING}|ham|olijfolie|truffels?|specerijen|servies|spullen|apparatuur)${NO_PERSON_BEFORE} (?:komt|komen|comes?) (?:\\w+ )?(?:uit|from) (?:${COUNTRY})`),
  everywhere("(?:hoog)?zwanger van (?:de |een |het |al |alle |nieuwe |goede |leuke )*(?:idee|ideeen|plan|plannen|betekenis|verwachting|verwachtingen|inspiratie|geur|geuren)"),
  everywhere("gay ?(?:pride|bar|club|scene)|pride ?(?:week|weekend|amsterdam)|crimineel (?:lekker|goed|druk|hard|duur)|verslaafd aan (?:koken|werken|zijn werk|haar werk|het vak|koffie|zoet\\w*|chocola\\w*)"),
  everywhere("griep ?(?:golf|seizoen|periode)|vitamine\\w*|koorts ?achtig\\w*|ziek (?:van|worden van) (?:het|de|al|dat|die) (?:gedoe|drukte|lawaai|gezeur)"),
];

/* ----- typing errors ----------------------------------------------------------- */

/** Words that are also found with one letter wrong. Short ones are not here: "kanker" is one away from "kanjer". */
const ALSO_MISSPELLED: [Topic, string][] = [
  ["health", "depressief depressie epilepsie diabetes migraine overspannen medicatie medicijnen psychisch schizofreen verslaafd verslaving autistisch arbeidsongeschikt gehandicapt depressed"],
  ["pregnancy", "zwanger zwangerschap bevalling pregnant"],
  ["faith", "moslim katholiek christelijk gereformeerd hoofddoek gelovig ramadan"],
  ["origin", "vluchteling asielzoeker statushouder allochtoon buitenlander marokkaan antilliaan surinamer nationaliteit"],
  ["politics", "communist"],
  ["union", "vakbond vakbondslid"],
  ["sex", "homoseksueel lesbisch biseksueel transgender geaardheid"],
  ["crime", "strafblad veroordeeld gevangenis gedetineerd"],
];
/** Real words that are one letter away from one of those. */
const REAL_WORDS = new Set(
  `artistisch zwager zanger zangers ramada hoofddoel hoofddoek mediatie meditatie dedicatie repressief regressief depressies vakbon vakband
  verspannen gedefineerd gehardheid gelovigs communisme`.split(/\s+/),
);

/** One letter too many, missing, wrong, or two that changed places. */
function oneWrong(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const [restA, restB] = [a.slice(i), b.slice(i)];
  return (
    restA.slice(1) === restB.slice(1) ||
    restA.slice(1) === restB ||
    restA === restB.slice(1) ||
    (restA[0] === restB[1] && restA[1] === restB[0] && restA.slice(2) === restB.slice(2))
  );
}

function misspelled(text: string): Topic | null {
  const typed = text.split(" ").filter((word) => word.length > 4 && !REAL_WORDS.has(word));
  const found = ALSO_MISSPELLED.find(([, list]) => list.split(" ").some((word) => typed.some((t) => oneWrong(t, word))));
  return found?.[0] ?? null;
}

/* ----- the check --------------------------------------------------------------- */

const TOPICS: [Topic, RegExp][] = [
  ["pregnancy", PREGNANCY],
  ["health", HEALTH],
  ["faith", FAITH],
  ["origin", ORIGIN],
  ["politics", POLITICS],
  ["union", UNION],
  ["sex", SEX],
  ["crime", CRIME],
];

/** Small letters without accents and signs. An invisible sign between two letters does not hide a word. */
export function plain(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\p{M}\p{Cf}]/gu, "")
    .toLowerCase()
    .replace(/[.!?;:]+/g, " . ")
    .replace(/,/g, " , ")
    .replace(/[^a-z0-9.,]+/g, " ")
    .replace(/ +/g, " ")
    .trim();
}

const SECRET = /\b(?:wachtwoord|password|pincode|alarmcode|deurcode|poortcode|toegangscode|kluiscode)\b(?: \w+)?(?: \.| ,)? (?:is |van )?(?:\w* ){0,3}\w*\d|\bcode\b(?: (?:van|voor|of|for)(?: \w+){1,3})?(?: \.| is)? \w*\d{3}/;
const PASSWORD = /\b(?:wachtwoord|password)\b[^.!?\n]{0,40}?(?::|\bis\b)\s*\S/i;
const MARKS = /<(?:email|phone|iban|btw|card|bsn|number)>/;

/** A phone number, mail address, IBAN, BSN or password. A day, an hour or a postcode is none. */
const holdsNumber = (text: string) =>
  MARKS.test(withoutContacts(text.replace(/[<>]/g, " ")).text) || SECRET.test(plain(text)) || PASSWORD.test(text);

/**
 * Why this may not be remembered, as one sentence for the screen, or null when nothing stands in the
 * way. `names` are the chef and the client it is about: a hotel may be called after a church.
 */
export function factRefusal(text: string, names: (string | null | undefined)[] = []): string | null {
  if (holdsNumber(text)) return WHY.number;
  let left = ` ${plain(text)} `;
  for (const name of names.map((n) => plain(n ?? "")).filter((n) => n.length > 2)) {
    left = left.split(` ${name} `).join(" , ");
  }
  for (const harmless of NOT_ABOUT_A_PERSON) left = left.replace(harmless, ",");
  const topic = TOPICS.find(([, pattern]) => pattern.test(left))?.[0] ?? misspelled(left);
  return topic ? WHY[topic] : null;
}
