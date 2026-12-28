/** What the login page says about `?error=`. Auth.js adds its own codes, such as "Verification". */
export function loginMessage(error: string | undefined, retry?: string): string | null {
  if (!error) return null;
  switch (error) {
    case "invalid-email":
      return "Vul een geldig e-mailadres in.";
    case "too-many":
      return `Te veel inlogpogingen. Probeer het over ${minutes(retry)} opnieuw.`;
    case "paused":
      return `Te vaak een verkeerd wachtwoord of een verkeerde code. Probeer het over ${minutes(retry)} opnieuw, of vraag hieronder een eenmalige inloglink aan.`;
    case "turnstile":
      return "Beveiligingscontrole mislukt. Probeer het opnieuw.";
    case "bad-credentials":
    case "CredentialsSignin":
      return "Inloggen mislukt. Controleer je e-mail, wachtwoord en 2FA-code.";
    case "password-missing-fields":
      return "Vul alle drie de velden in om met wachtwoord in te loggen. Geen wachtwoord? Gebruik de eenmalige inloglink.";
    case "recovery-invalid":
      return "Herstellink ongeldig of al gebruikt. Vraag een nieuwe aan.";
    case "recovery-totp-missing":
      return "2FA is in de tussentijd al gereset. Log in via een eenmalige inloglink.";
    case "Verification":
      return "Deze inloglink is verlopen of al gebruikt. Een link werkt één keer en 15 minuten lang. Vul je e-mailadres in, dan sturen we je een nieuwe.";
    default:
      return "Inloggen is niet gelukt. Vraag hieronder een nieuwe inloglink aan.";
  }
}

function minutes(seconds: string | undefined): string {
  const n = Math.ceil(Number(seconds) / 60);
  if (!Number.isFinite(n)) return "enkele minuten";
  return n <= 1 ? "één minuut" : `${n} minuten`;
}
