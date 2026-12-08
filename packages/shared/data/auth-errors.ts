const messagesByCode: Record<string, string> = {
    INVALID_EMAIL_OR_PASSWORD: "Nieprawidłowy adres e-mail lub hasło.",
    INVALID_PASSWORD: "Nieprawidłowe hasło.",
    INVALID_EMAIL: "Podaj prawidłowy adres e-mail.",
    EMAIL_NOT_VERIFIED: "Adres e-mail nie został jeszcze potwierdzony.",
    EMAIL_ALREADY_VERIFIED: "Ten adres e-mail został już potwierdzony.",
    PASSWORD_TOO_SHORT: "Hasło musi mieć co najmniej 8 znaków.",
    PASSWORD_TOO_LONG: "Hasło może mieć maksymalnie 128 znaków.",
    USER_ALREADY_EXISTS: "Konto z tym adresem e-mail już istnieje.",
    USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: "Konto z tym adresem e-mail już istnieje.",
    SESSION_EXPIRED: "Sesja wygasła. Zaloguj się ponownie i spróbuj jeszcze raz.",
    SESSION_NOT_FRESH: "Dla bezpieczeństwa zaloguj się ponownie i spróbuj jeszcze raz.",
    TOO_MANY_REQUESTS: "Zbyt wiele prób. Spróbuj ponownie później.",
};

const codesByMessage: Record<string, string> = {
    "invalid email or password": "INVALID_EMAIL_OR_PASSWORD",
    "invalid password": "INVALID_PASSWORD",
    "invalid email": "INVALID_EMAIL",
    "email not verified": "EMAIL_NOT_VERIFIED",
    "email is already verified": "EMAIL_ALREADY_VERIFIED",
    "password too short": "PASSWORD_TOO_SHORT",
    "password too long": "PASSWORD_TOO_LONG",
    "user already exists": "USER_ALREADY_EXISTS",
    "user already exists. use another email": "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL",
    "session expired. re-authenticate to perform this action": "SESSION_EXPIRED",
    "session is not fresh": "SESSION_NOT_FRESH",
};

export function getAuthErrorMessage(
    error: unknown,
    fallback = "Nie udało się wykonać tej operacji. Spróbuj ponownie.",
) {
    if (typeof error !== "object" || error === null) return fallback;

    const details = error as {code?: unknown; message?: unknown; status?: unknown};
    if (details.status === 429) return messagesByCode.TOO_MANY_REQUESTS;

    const code = typeof details.code === "string" ? details.code : "";
    if (Object.prototype.hasOwnProperty.call(messagesByCode, code)) return messagesByCode[code];

    const message = typeof details.message === "string"
        ? details.message.trim().replace(/\.$/, "").toLowerCase()
        : "";
    const messageCode = Object.prototype.hasOwnProperty.call(codesByMessage, message) ? codesByMessage[message] : undefined;
    return messageCode ? messagesByCode[messageCode] : fallback;
}
