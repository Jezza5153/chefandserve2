/** Input fields that many tools share, so the model reads the same words everywhere. */
import { z } from "zod";

export const chefIdField = z.string().min(1, "chefId is verplicht").describe("Id van de chef (uuid), uit chefs.find");
export const clientIdField = z.string().min(1, "clientId is verplicht").describe("Id van de klant (uuid), uit clients.find");
export const shiftIdField = z.string().min(1, "shiftId is verplicht").describe("Id van de dienst (uuid), uit shifts.find");
export const hoursIdField = z
  .string()
  .min(1, "hoursId is verplicht")
  .describe("Id van de urenregel (uuid), uit hours.list_awaiting_approval");

/** `standard` is the number the tool uses when the model gives none. */
export const limitField = (max: number, standard: number) =>
  z.number().int().min(1).max(max).optional().describe(`Hoeveel resultaten hoogstens. Standaard ${standard}`);
