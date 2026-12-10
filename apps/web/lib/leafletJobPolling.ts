export async function fetchLeafletJob<T>(load: () => Promise<T | null>): Promise<
    {kind: "ready"; job: T} | {kind: "missing"} | {kind: "retry"}
> {
    try {
        const job = await load()
        return job === null ? {kind: "missing"} : {kind: "ready", job}
    } catch {
        return {kind: "retry"}
    }
}
