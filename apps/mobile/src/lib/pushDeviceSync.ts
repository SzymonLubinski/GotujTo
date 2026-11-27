// Porządkujemy rejestrację, wyłączenie i wylogowanie, aby starsza operacja
// nie przywróciła urządzenia po jego odłączeniu od konta.
let previous: Promise<void> = Promise.resolve();

export function runPushDeviceOperation<T>(work: () => Promise<T>): Promise<T> {
    const current = previous.then(work);
    previous = current.then(() => undefined, () => undefined);
    return current;
}
