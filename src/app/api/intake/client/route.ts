import { receiveOldForm } from "@/lib/intake/handler";

/**
 * A request of a client through the old form. The website has its own forms now. This address stays
 * closed unless JOTFORM_WEBHOOK_SECRET is set, and can go once the old form is off.
 */
export function POST(request: Request): Promise<Response> {
  return receiveOldForm(request, "client");
}

export function GET(): Response {
  return new Response(null, { status: 404 });
}
