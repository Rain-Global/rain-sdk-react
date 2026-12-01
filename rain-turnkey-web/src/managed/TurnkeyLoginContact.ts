import { RainError } from "@rainxyz/core";

/** Where a one-time code is delivered: an email address, or a phone number by SMS. */
export type TurnkeyLoginContact = { readonly email: string } | { readonly phone: string };

export interface CanonicalContact {
  readonly kind: "email" | "phone";
  readonly value: string;
}

const PHONE_FORMATTING = /[\s.\-()]/g;
const E164 = /^\+\d{6,15}$/;

/**
 * The account key for a contact, identical on every platform: emails are trimmed and lowercased;
 * phone numbers lose spaces, dots, hyphens and parentheses and must then be E.164.
 */
export function canonicalContact(contact: TurnkeyLoginContact): CanonicalContact {
  if (contact && "email" in contact && typeof contact.email === "string") {
    const email = contact.email.trim().toLowerCase();
    if (email.length < 3 || !email.includes("@")) {
      throw new RainError.InvalidConfig("Not a valid email address");
    }
    return { kind: "email", value: email };
  }
  if (contact && "phone" in contact && typeof contact.phone === "string") {
    const phone = contact.phone.replace(PHONE_FORMATTING, "");
    if (!E164.test(phone)) {
      throw new RainError.InvalidConfig(
        "Not a valid phone number — use the international format, like +15551234567",
      );
    }
    return { kind: "phone", value: phone };
  }
  throw new RainError.InvalidConfig("A login contact needs an email or a phone number");
}
