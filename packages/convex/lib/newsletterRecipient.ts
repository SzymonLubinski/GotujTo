type NewsletterPreference = {emailNewsletterEnabled: boolean} | null;
type NewsletterUser = {email: string; emailVerified: boolean; name?: string | null} | null;

export function getEligibleNewsletterAddress(preference: NewsletterPreference, user: NewsletterUser) {
    if (!preference?.emailNewsletterEnabled || !user?.emailVerified || !user.email.trim()) return null;
    const email = user.email.trim().toLowerCase();
    const name = typeof user.name === "string" && user.name.trim() ? user.name.trim().slice(0, 120) : undefined;
    return {email, name};
}
