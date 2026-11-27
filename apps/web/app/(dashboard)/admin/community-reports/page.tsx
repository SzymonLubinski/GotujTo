import Link from "next/link";
import {fetchMutation, fetchQuery} from "convex/nextjs";
import {revalidatePath} from "next/cache";
import {api} from "@gotujto/convex/_generated/api";
import type {Id} from "@gotujto/convex/_generated/dataModel";
import {getAdminSecret} from "@/lib/auth/getAdminSecret";
import {requireAdminRequest} from "@/lib/auth/requireAdminRequest";

async function dismissReport(formData: FormData) {
    "use server";
    await requireAdminRequest();
    const id = formData.get("reportId");
    if (typeof id !== "string") return;
    await fetchMutation(api.userDashboard.dismissCommunityReport, {adminSecret: getAdminSecret(), reportId: id as Id<"communityReports">});
    revalidatePath("/admin/community-reports");
}

async function moderateReport(formData: FormData) {
    "use server";
    await requireAdminRequest();
    const targetId = formData.get("targetId");
    const operation = formData.get("operation");
    if (typeof targetId !== "string" || typeof operation !== "string") return;
    if (operation === "suspend" || operation === "unsuspend") {
        await fetchMutation(api.userDashboard.setCommunityPublishingSuspended, {adminSecret: getAdminSecret(), userId: targetId, suspended: operation === "suspend"});
    } else if (operation === "hideBlog" || operation === "showBlog") {
        await fetchMutation(api.userDashboard.setReportedBlogVisibility, {adminSecret: getAdminSecret(), blogId: targetId as Id<"blog">, visible: operation === "showBlog"});
    }
    revalidatePath("/admin/community-reports");
}

export default async function CommunityReportsPage() {
    await requireAdminRequest();
    const reports = await fetchQuery(api.userDashboard.getCommunityReportsForAdmin, {adminSecret: getAdminSecret()});
    return <main className="mx-auto max-w-4xl space-y-5 px-4 py-8">
        <h1 className="text-3xl font-bold">Zgłoszenia społeczności</h1>
        <p className="text-muted-foreground">Sprawdź zgłoszony profil lub treść, podejmij odpowiednie działanie, a następnie oznacz zgłoszenie jako przejrzane.</p>
        {reports.length === 0 ? <p>Brak zgłoszeń.</p> : <ul className="space-y-3">{reports.map(report => {
            const href = report.targetType === "user" ? `/u/${encodeURIComponent(report.targetId)}` : `/${report.targetType}/${encodeURIComponent(report.targetId)}`;
            const label = report.targetType === "user" ? "Profil użytkownika" : report.targetType === "recipe" ? "Przepis" : "Wpis blogowy";
            return <li key={report._id} className="rounded-xl border p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div><p className="font-semibold">{label}{report.reviewedAt ? " · przejrzane" : " · nowe"}</p><p className="text-sm text-muted-foreground">{new Intl.DateTimeFormat("pl-PL", {dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Warsaw"}).format(report.createdAt)}</p><Link className="text-lime-500 underline" href={href} target="_blank">Otwórz zgłoszenie</Link></div>
                    <div className="flex flex-wrap gap-2">
                        {report.targetType === "user" && <form action={moderateReport} className="flex flex-wrap gap-2"><input type="hidden" name="targetId" value={report.targetId} /><button className="rounded-lg border border-red-500 px-3 py-2 text-sm" name="operation" value="suspend">Ogranicz publikowanie</button><button className="rounded-lg border px-3 py-2 text-sm" name="operation" value="unsuspend">Cofnij ograniczenie</button></form>}
                        {report.targetType === "blog" && <form action={moderateReport} className="flex flex-wrap gap-2"><input type="hidden" name="targetId" value={report.targetId} /><button className="rounded-lg border border-red-500 px-3 py-2 text-sm" name="operation" value="hideBlog">Ukryj wpis</button><button className="rounded-lg border px-3 py-2 text-sm" name="operation" value="showBlog">Przywróć wpis</button></form>}
                        <form action={dismissReport}><input type="hidden" name="reportId" value={report._id} /><button disabled={!!report.reviewedAt} className="rounded-lg border px-4 py-2 text-sm disabled:opacity-50" type="submit">{report.reviewedAt ? "Przejrzane" : "Oznacz jako przejrzane"}</button></form>
                    </div>
                </div>
            </li>;
        })}</ul>}
    </main>;
}
