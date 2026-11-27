"use client"

import {useState} from "react"
import {useQuery} from "convex/react"
import {api} from "@gotujto/convex/_generated/api"
import type {Id} from "@gotujto/convex/_generated/dataModel"
import {listLeafletMatchesAction, removeLeafletMatchAction, updateLeafletMatchAction} from "@/app/actions"
import {Button} from "@/components/ui/button"

export type LeafletMatch = {sourceName: string; normalizedName: string; productId: string; productName: string | null}
type Match = LeafletMatch

function MatchEditor({match, busy, onCancel, onSave}: {
    match: Match
    busy: boolean
    onCancel: () => void
    onSave: (sourceName: string, productId: Id<"products">) => void
}) {
    const [sourceName, setSourceName] = useState(match.sourceName)
    const [phrase, setPhrase] = useState(match.productName ?? "")
    const [selectedId, setSelectedId] = useState<string | null>(match.productName ? match.productId : null)
    const [searching, setSearching] = useState(false)
    const products = useQuery(api.products.searchProducts, searching && phrase.trim().length >= 2 ? {phrase} : "skip")

    return <div className="mt-3 space-y-3 rounded-lg border bg-background p-3">
        <label className="block text-xs font-medium text-muted-foreground">Nazwa z gazetki
            <input className="mt-1 w-full rounded-lg border bg-background p-2 text-sm text-foreground" value={sourceName} maxLength={300} onChange={event => setSourceName(event.target.value)} />
        </label>
        <label className="block text-xs font-medium text-muted-foreground">Produkt z bazy
            <input className="mt-1 w-full rounded-lg border bg-background p-2 text-sm text-foreground" value={phrase} onChange={event => { setPhrase(event.target.value); setSelectedId(null); setSearching(true) }} />
        </label>
        {searching && phrase.trim().length >= 2 && <div className="max-h-40 overflow-y-auto rounded-lg border p-1">
            {products === undefined ? <p className="p-2 text-xs text-muted-foreground">Wyszukiwanie...</p> : products.length === 0 ? <p className="p-2 text-xs text-muted-foreground">Brak wyników.</p> : products.map(product =>
                <button type="button" key={product._id} className="block w-full rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted" onClick={() => { setSelectedId(product._id); setPhrase(product.name); setSearching(false) }}>{product.name}</button>
            )}
        </div>}
        {!selectedId && <p className="text-xs text-muted-foreground">Wybierz produkt z listy wyników.</p>}
        <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" disabled={busy || !selectedId || !sourceName.trim()} onClick={() => { if (selectedId) onSave(sourceName, selectedId as Id<"products">) }}>Zapisz zmianę</Button>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onCancel}>Anuluj</Button>
        </div>
    </div>
}

export default function LeafletMatchManager({onChanged, onBusyChange}: {onChanged: (matches: LeafletMatch[] | null) => void; onBusyChange: (busy: boolean) => void}) {
    const [matches, setMatches] = useState<Match[]>([])
    const [busy, setBusy] = useState(false)
    const [editing, setEditing] = useState<string | null>(null)
    const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
    const [error, setError] = useState<string | null>(null)
    const [message, setMessage] = useState<string | null>(null)

    function setWorking(value: boolean) {
        setBusy(value)
        onBusyChange(value)
    }

    async function refresh() {
        setWorking(true); setError(null)
        try {
            const items = await listLeafletMatchesAction()
            setMatches(items); onChanged(items)
        } catch { setError("Nie udało się pobrać dopasowań.") }
        finally { setWorking(false) }
    }
    async function save(match: Match, sourceName: string, productId: Id<"products">) {
        setWorking(true); setError(null); setMessage(null)
        let saved = false
        try {
            const response = await updateLeafletMatchAction(match.normalizedName, sourceName, productId)
            if ("reason" in response) {
                setError(response.reason === "duplicate" ? "Ta nazwa ma już zapisane dopasowanie." : "Nie znaleziono dopasowania. Odśwież listę.")
                return
            }
            saved = true
            setEditing(null)
            const items = await listLeafletMatchesAction()
            setMatches(items); onChanged(items); setMessage("Zapisano zmianę dopasowania.")
        } catch {
            if (saved) { onChanged(null); setError("Zmiana została zapisana, ale nie udało się odświeżyć listy. Zamknij i otwórz ją ponownie.") }
            else setError("Nie udało się zapisać zmiany. Sprawdź wybrany produkt.")
        }
        finally { setWorking(false) }
    }
    async function remove(match: Match) {
        setWorking(true); setError(null); setMessage(null)
        let removed = false
        try {
            await removeLeafletMatchAction(match.normalizedName)
            removed = true
            setConfirmDelete(null)
            const items = await listLeafletMatchesAction()
            setMatches(items); onChanged(items); setMessage("Usunięto dopasowanie.")
        } catch {
            if (removed) { onChanged(null); setError("Dopasowanie usunięto, ale nie udało się odświeżyć listy. Zamknij i otwórz ją ponownie.") }
            else setError("Nie udało się usunąć dopasowania.")
        }
        finally { setWorking(false) }
    }

    return <details className="rounded-xl border p-4 text-sm" onToggle={event => { if (event.currentTarget.open) void refresh() }}>
        <summary className="cursor-pointer font-medium">Zapamiętane dopasowania</summary>
        <p className="mt-2 text-muted-foreground">Zmień produkt lub nazwę, albo usuń zapamiętaną regułę.</p>
        {busy && <p role="status" className="mt-2 text-muted-foreground">Przetwarzanie...</p>}
        {error && <p role="alert" className="mt-2 text-destructive">{error}</p>}
        {message && <p role="status" className="mt-2 text-lime-500">{message}</p>}
        {!busy && matches.length === 0 && <p className="mt-2 text-muted-foreground">Brak zapamiętanych dopasowań.</p>}
        <div className="mt-3 max-h-96 space-y-2 overflow-y-auto">
            {matches.map(match => <div key={match.normalizedName} className="rounded-lg border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="break-words">{match.sourceName} <span className="text-muted-foreground">→</span> <strong>{match.productName ?? "Produkt niedostępny"}</strong></p>
                    {editing !== match.normalizedName && <div className="flex gap-2">
                        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => { setEditing(match.normalizedName); setConfirmDelete(null); setError(null); setMessage(null) }}>Edytuj</Button>
                        {confirmDelete === match.normalizedName ? <>
                            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => remove(match)}>Potwierdź usunięcie</Button>
                            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmDelete(null)}>Anuluj</Button>
                        </> : <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => { setConfirmDelete(match.normalizedName); setError(null); setMessage(null) }}>Usuń</Button>}
                    </div>}
                </div>
                {editing === match.normalizedName && <MatchEditor key={match.normalizedName} match={match} busy={busy} onCancel={() => setEditing(null)} onSave={(sourceName, productId) => void save(match, sourceName, productId)} />}
            </div>)}
        </div>
    </details>
}
