"use server";

import z from "zod";
import {productSchema} from "@/lib/schemas/product";
import {fetchAction, fetchMutation, fetchQuery} from "convex/nextjs";
import {fetchAuthMutation} from "@/lib/auth-server";
import {api} from "@gotujto/convex/_generated/api";
import {dealsFormSchema, DealsFormValues} from "@/lib/schemas/deals";
import {dealDateRange} from "@/lib/dealDates";
import {requireAdminRequest} from "@/lib/auth/requireAdminRequest";
import {getAdminSecret} from "@/lib/auth/getAdminSecret";
import type {FunctionArgs} from "convex/server";
import {revalidatePath} from "next/cache";
import {deleteVideoObject} from "@/lib/cloud/deleteVideo";
import {Id} from "@gotujto/convex/_generated/dataModel";
import {headers} from "next/headers";
import {createHmac} from "node:crypto";
import {Resend, type ErrorResponse} from "resend";
import {
    contactSubmissionSchema,
    type ContactSubmission,
} from "@/lib/schemas/contact";

type CreateRecipeValues = Omit<
    FunctionArgs<typeof api.recipes.createRecipe>,
    "adminSecret"
>;

type UpdateRecipeValues = Omit<
    FunctionArgs<typeof api.recipes.updateRecipe>,
    "adminSecret"
>;

async function deleteVideoOrQueue(videoKey: string | null | undefined) {
    if (!videoKey) {
        return;
    }

    try {
        await deleteVideoObject(videoKey);
    } catch {
        console.error("Nie udalo sie usunac filmu z magazynu. Dodano ponowna probe.");
        await fetchMutation(api.userDashboard.enqueueVideoCleanupForAdmin, {
            adminSecret: getAdminSecret(),
            videoKey,
        });
    }
}
export async function addProductAction(value: z.infer<typeof productSchema>) {
    await requireAdminRequest();
    try {
        const parsed = productSchema.safeParse(value);
        if (!parsed.success) {
            return "produkt nie przeszedł analizy"
        }

        const isExisting = await fetchQuery(api.products.checkProductExists, {name: value.name.toLowerCase()})
        if (isExisting) {
            return `product ${value.name} już istnieje`
        }

        await fetchMutation(api.products.createProduct, {
            adminSecret: getAdminSecret(),
            name: value.name.toLowerCase(),
            type: value.type,
        })
        return `dodano produkt ${value.name}`

    } catch {
        return "błąd w procesie dodania produktu"
    }
}

export async function addDealsAction(value: DealsFormValues, metadata: {sourceName?: string; correctedProductId?: string; correctedProductName?: string; originalStartsAt?: string | null; originalEndsAt?: string | null}[] = []) {
    await requireAdminRequest();
    try {
        const parsed = dealsFormSchema.safeParse(value);
        if (!parsed.success) {
            return {
                success: false,
                error: "promocje mają błędną walidację",
            };
        }

        const data = parsed.data.deals.map((item, index) => {
            return {
                ...item,
                ...(metadata[index]?.sourceName?.trim() ? {sourceProductName: metadata[index].sourceName!.trim()} : {}),
                productId: item.productId ? item.productId as Id<"products"> : undefined,
                groupId: item.groupId ? item.groupId as Id<"promotionGroups"> : undefined,
                promotionDescription:
                    item.promotionDescription?.trim() ||
                    undefined,
                ...dealDateRange(item.startsAt, item.endsAt),
            };
        });
        const result = await fetchMutation((api as any).deals.createDeals, {
            adminSecret: getAdminSecret(),
            deals: data
        }) as {inserted: number; skipped: number; insertedIndices?: number[]};
        const corrections = metadata.flatMap((entry, index) => entry.sourceName?.trim() && entry.correctedProductId && entry.correctedProductId === parsed.data.deals[index]?.productId && !parsed.data.deals[index]?.groupId
            ? [{sourceName: entry.sourceName.trim(), productId: entry.correctedProductId as Id<"products">}] : []);
        const insertedIndices = new Set(result.insertedIndices ?? []);
        const feedback = metadata.flatMap((entry, index) => {
            const deal = parsed.data.deals[index];
            if (!deal || !entry.sourceName?.trim()) return [];
            const events: {kind: "korekta_produktu" | "korekta_daty"; detail: string; sourceName: string; store: string}[] = [];
            const sourceName = entry.sourceName.trim();
            if (entry.correctedProductId && entry.correctedProductId === deal.productId && !deal.groupId) {
                const productName = entry.correctedProductName?.trim().slice(0, 200) || "produkt z katalogu";
                events.push({kind: "korekta_produktu", detail: `Wybrano produkt: ${productName}${insertedIndices.has(index) ? "" : " (istniejąca oferta bez zmian)"}`, sourceName, store: deal.store});
            }
            if (insertedIndices.has(index) && entry.originalStartsAt !== undefined && entry.originalEndsAt !== undefined &&
                (entry.originalStartsAt !== deal.startsAt.slice(0, 10) || entry.originalEndsAt !== deal.endsAt.slice(0, 10))) {
                const before = `${entry.originalStartsAt ?? "brak"}–${entry.originalEndsAt ?? "brak"}`;
                events.push({kind: "korekta_daty", detail: `${before} → ${deal.startsAt.slice(0, 10)}–${deal.endsAt.slice(0, 10)}`, sourceName, store: deal.store});
            }
            return events;
        });
        let learned = {saved: 0, conflicts: [] as string[]};
        let learningError = false;
        try {
            if (corrections.length) learned = await fetchMutation((api as any).leafletAliases.rememberConfirmed, {adminSecret: getAdminSecret(), corrections}) as typeof learned;
        } catch { learningError = true; }
        let feedbackError = false;
        try {
            if (feedback.length) await fetchMutation((api as any).leafletFeedback.recordCorrections, {adminSecret: getAdminSecret(), corrections: feedback});
        } catch { feedbackError = true; }
        return {success: true, ...result, learned: learned.saved, learningConflicts: learned.conflicts, learningError, feedbackError};
    } catch (error) {
        console.error("dodanie promocji:", error)
        return {
            success: false,
            error: "błąd w procesie dodania promocji",
        }
    }
}

export async function listPromotionGroupsAction() {
    await requireAdminRequest();
    return fetchQuery((api as any).promotionGroups.list, {adminSecret: getAdminSecret()}) as Promise<{id: string; name: string; productCount: number}[]>;
}

export async function listLeafletMatchesAction() {
    await requireAdminRequest();
    return fetchQuery((api as any).leafletAliases.list, {adminSecret: getAdminSecret()}) as Promise<{sourceName: string; normalizedName: string; productId: string; productName: string | null}[]>;
}

export async function updateLeafletMatchAction(originalName: string, sourceName: string, productId: Id<"products">) {
    await requireAdminRequest();
    return fetchMutation((api as any).leafletAliases.update, {adminSecret: getAdminSecret(), originalName, sourceName, productId}) as Promise<{ok: true} | {ok: false; reason: "missing" | "duplicate"}>;
}

export async function removeLeafletMatchAction(normalizedName: string) {
    await requireAdminRequest();
    await fetchMutation((api as any).leafletAliases.remove, {adminSecret: getAdminSecret(), normalizedName});
}

export async function listIgnoredLeafletProductsAction() {
    await requireAdminRequest();
    return fetchQuery((api as any).leafletIgnored.list, {adminSecret: getAdminSecret()}) as Promise<{sourceName: string; normalizedName: string}[]>;
}

export async function ignoreLeafletProductAction(sourceName: string, store?: string) {
    await requireAdminRequest();
    const item = await fetchMutation((api as any).leafletIgnored.ignore, {adminSecret: getAdminSecret(), sourceName}) as {sourceName: string; normalizedName: string};
    let feedbackError = false;
    try { await fetchMutation((api as any).leafletFeedback.recordCorrections, {adminSecret: getAdminSecret(), corrections: [{kind: "ignorowanie", detail: "Użytkownik wybrał ignorowanie produktu", sourceName: item.sourceName, ...(store ? {store} : {})}]}); }
    catch { feedbackError = true; }
    return {...item, feedbackError};
}

export async function leafletFeedbackSummaryAction() {
    await requireAdminRequest();
    return fetchQuery((api as any).leafletFeedback.summary, {adminSecret: getAdminSecret()}) as Promise<{ai: {kind: string; label: string; count: number; latestDetail: string; sourceName?: string; store?: string; lastSeenAt: number}[]; user: {kind: string; label: string; count: number; latestDetail: string; sourceName?: string; store?: string; lastSeenAt: number}[]; recent: {source: "ai" | "user"; kind: string; detail: string; createdAt: number; sourceName?: string; store?: string; page?: number}[]; scanned: number; limit: number}>;
}

export async function restoreLeafletProductAction(normalizedName: string) {
    await requireAdminRequest();
    await fetchMutation((api as any).leafletIgnored.restore, {adminSecret: getAdminSecret(), normalizedName});
}

export async function rememberLeafletProductAction(sourceName: string, productId: Id<"products">) {
    await requireAdminRequest();
    return fetchMutation((api as any).leafletAliases.remember, {adminSecret: getAdminSecret(), sourceName, productId}) as Promise<{productName: string}>;
}

export async function createLeafletUploadAction(fileName: string, size: number, store: string, analysisMode: "free" | "paid" = "free") {
    await requireAdminRequest();
    if (analysisMode !== "free" && analysisMode !== "paid") throw new Error("Nieprawidłowy tryb analizy.");
    const {prepareLeafletR2} = await import("@/lib/cloud/leafletR2");
    const {r2File, uploadUrl} = await prepareLeafletR2(fileName, size);
    const id = await fetchMutation((api as any).leafletGemini.prepareR2, {adminSecret: getAdminSecret(), fileName, store, r2File, analysisMode});
    return {id: id as string, uploadUrl};
}

export async function startLeafletAnalysisAction(id: string) {
    await requireAdminRequest();
    return fetchMutation((api as any).leafletGemini.activateR2, {adminSecret: getAdminSecret(), id}) as Promise<boolean>;
}

export async function getLeafletAnalysisAction(id: string) {
    await requireAdminRequest();
    return fetchQuery((api as any).leafletGemini.get, {adminSecret: getAdminSecret(), id}) as Promise<{status: "uploading" | "queued" | "processing" | "complete" | "failed" | "cancelled"; analysisMode?: "free" | "paid"; resultJson?: string; error?: string; progressJson?: string; resumeExpiresAt?: number} | null>;
}

export async function cancelLeafletAnalysisAction(id: string) {
    await requireAdminRequest();
    return fetchMutation((api as any).leafletGemini.cancel, {adminSecret: getAdminSecret(), id}) as Promise<{status: "uploading" | "queued" | "processing" | "complete" | "failed" | "cancelled" | "missing"}>;
}

export async function resumeLeafletAnalysisAction(id: string) {
    await requireAdminRequest();
    const key = await fetchQuery((api as any).leafletGemini.getR2Key, {adminSecret: getAdminSecret(), id}) as string | null;
    const r2File = key ? await (await import("@/lib/cloud/leafletR2")).signLeafletR2(key) : undefined;
    return fetchMutation((api as any).leafletGemini.resume, {adminSecret: getAdminSecret(), id, ...(r2File ? {r2File} : {})}) as Promise<{ok: true} | {ok: false; reason: "missing" | "expired" | "file_missing"}>;
}

export async function discardLeafletAnalysisAction(id: string) {
    await requireAdminRequest();
    return fetchMutation((api as any).leafletGemini.discard, {adminSecret: getAdminSecret(), id}) as Promise<{ok: boolean}>;
}

export async function sendTestNewsletterAction() {
    await requireAdminRequest();

    try {
        const result = await fetchAction(api.notifications.sendTestNewsletter, {
            adminSecret: getAdminSecret(),
        });

        if (result.sent === 1) {
            return {success: true};
        }

        return {success: false, error: "Brevo nie wyslal wiadomosci testowej."};
    } catch {
        return {success: false, error: "Nie udalo sie wyslac newslettera testowego. Sprawdz zgode newslettera dla adresu testowego."};
    }
}

export async function createRecipe(value: CreateRecipeValues,) {
    await requireAdminRequest();

    try {
        return await fetchMutation(
            api.recipes.createRecipe,
            {
                ...value,
                adminSecret: getAdminSecret(),
            },
        );
    } catch (error) {
        console.error("createRecipe:", error);
        throw new Error(
            "Nie udało się dodać przepisu.",
        );
    }
}

export async function updateRecipe(value: UpdateRecipeValues,) {
    await requireAdminRequest();

    try {
        const result = await fetchMutation(
            api.recipes.updateRecipe,
            {
                ...value,
                adminSecret: getAdminSecret(),
            },
        );
        await deleteVideoOrQueue(result.replacedVideoKey);

        return result.recipeId;
    } catch (error) {
        console.error("updateRecipe:", error);
        throw new Error(
            "Nie udało się zaktualizować przepisu.",
        );
    }
}

const MAX_IMAGE_SIZE = 10 * 1024 * 1024;

const allowedImageTypes = new Set([
    "image/jpeg",
    "image/png",
    "image/webp",
]);

type ImageUploadInput = {
    contentType: string;
    size: number;
};

export async function generateImageUploadUrlAction({contentType, size}: ImageUploadInput) {
    await requireAdminRequest();

    if (!allowedImageTypes.has(contentType)) {
        throw new Error("Dozwolone formaty: JPG, PNG i WebP.");
    }

    if (
        !Number.isSafeInteger(size) ||
        size <= 0 ||
        size > MAX_IMAGE_SIZE
    ) {
        throw new Error("Zdjęcie może mieć maksymalnie 10 MB.");
    }

    return await fetchMutation(
        api.recipes.generateImageUploadUrl,
        {
            adminSecret: getAdminSecret(),
        },
    );
}

export async function registerPendingAdminImageUploadAction(storageId: Id<"_storage">) {
    await requireAdminRequest();
    await fetchMutation(api.recipes.registerPendingAdminImageUpload, {
        adminSecret: getAdminSecret(),
        storageId,
    });
}

type SaveDraftArgs = Omit<
    FunctionArgs<
        typeof api.recipeImports.saveDraft
    >,
    "adminSecret"
>;

export async function saveDraftAction(
    args: SaveDraftArgs,
) {
    await requireAdminRequest();

    await fetchMutation(
        api.recipeImports.saveDraft,
        {
            ...args,
            adminSecret: getAdminSecret(),
        },
    );

    return {
        success: true,
    };
}

function getContactConfig() {
    const apiKey = process.env.RESEND_API_KEY;
    const from = process.env.RESEND_FROM_EMAIL;
    const recipient = process.env.CONTACT_RECIPIENT_EMAIL;
    const rateLimitSecret = process.env.CONTACT_RATE_LIMIT_SECRET;

    if (!apiKey || !from || !recipient || !rateLimitSecret) {
        throw new Error("Brak konfiguracji formularza kontaktowego.");
    }

    return {apiKey, from, recipient, rateLimitSecret};
}

function getClientIp(requestHeaders: Headers) {
    const forwardedFor = requestHeaders.get("x-forwarded-for");

    if (forwardedFor) {
        return forwardedFor.split(",")[0]?.trim() ?? "unknown";
    }

    return requestHeaders.get("x-real-ip") ?? "unknown";
}

function formatRetryAfter(retryAfterSeconds: number) {
    const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));

    return `Spróbuj ponownie za około ${minutes} min.`;
}

function getContactSubject(submission: ContactSubmission) {
    if (!submission.recipe) {
        return "Wiadomość z formularza kontaktowego GotujTo";
    }

    return `Zgłoszenie błędu: ${submission.recipe.name}`;
}

function getContactText(submission: ContactSubmission) {
    const categoryLabels = {
        contact: "Kontakt",
        "recipe-ingredients": "Składniki",
        "recipe-steps": "Kroki przygotowania",
        "recipe-photo": "Zdjęcie lub film",
        "recipe-other": "Inny problem",
    };

    return [
        `Kategoria: ${categoryLabels[submission.category]}`,
        submission.recipe
            ? `Przepis: ${submission.recipe.name} (${submission.recipe.id})`
            : null,
        submission.recipe
            ? `Adres przepisu: ${submission.recipe.url}`
            : null,
        submission.email
            ? `E-mail zwrotny: ${submission.email}`
            : "E-mail zwrotny: nie podano",
        "",
        "Wiadomość:",
        submission.message,
    ].filter((line): line is string => line !== null).join("\n");
}

function getResendErrorMessage(error: ErrorResponse) {
    if (
        error.name === "missing_api_key" ||
        error.name === "invalid_api_key" ||
        error.name === "restricted_api_key"
    ) {
        return "Sprawdź lokalną konfigurację RESEND_API_KEY.";
    }

    if (error.name === "invalid_from_address") {
        return "Resend odrzucił adres nadawcy. Sprawdź RESEND_FROM_EMAIL.";
    }

    if (
        error.name === "daily_quota_exceeded" ||
        error.name === "monthly_quota_exceeded" ||
        error.name === "rate_limit_exceeded"
    ) {
        return "Limit wysyłki Resend został osiągnięty. Spróbuj ponownie później.";
    }

    return "Resend odrzucił wiadomość. Sprawdź konfigurację nadawcy i odbiorcy.";
}

export async function sendContactMessageAction(
    input: ContactSubmission,
) {
    const parsed = contactSubmissionSchema.safeParse(input);

    if (!parsed.success) {
        return {
            success: false,
            error: "Sprawdź poprawność formularza.",
        };
    }

    const submission = parsed.data;
    const now = Date.now();

    if (
        now - submission.formStartedAt < 3_000 ||
        now - submission.formStartedAt > 2 * 60 * 60 * 1_000
    ) {
        return {
            success: false,
            error: "Spróbuj wypełnić formularz ponownie.",
        };
    }

    if (submission.honeypot) {
        return {success: true};
    }

    let config: ReturnType<typeof getContactConfig>;

    try {
        config = getContactConfig();
    } catch {
        return {
            success: false,
            error: "Brakuje lokalnej konfiguracji formularza kontaktowego.",
        };
    }

    try {
        const requestHeaders = await headers();
        const clientIp = getClientIp(requestHeaders);
        const rateLimitKey = createHmac("sha256", config.rateLimitSecret)
            .update(clientIp)
            .digest("hex");
        const rateLimit = await fetchMutation(
            api.contactRateLimits.consume,
            {
                key: rateLimitKey,
                now,
                rateLimitSecret: config.rateLimitSecret,
            },
        );

        if (rateLimit.allowed === false) {
            return {
                success: false,
                error: formatRetryAfter(rateLimit.retryAfterSeconds),
            };
        }

        const resend = new Resend(config.apiKey);
        const {error} = await resend.emails.send({
            from: config.from,
            to: [config.recipient],
            replyTo: submission.email || undefined,
            subject: getContactSubject(submission),
            text: getContactText(submission),
        });

        if (error) {
            console.error("Wysyłka formularza kontaktowego nie powiodła się.", {
                code: error.name,
                statusCode: error.statusCode,
            });
            return {
                success: false,
                error: getResendErrorMessage(error),
            };
        }

        return {success: true};
    } catch {
        return {
            success: false,
            error: "Nie udało się wysłać wiadomości. Spróbuj ponownie później.",
        };
    }
}

type GetNextForReviewArgs = Omit<
    FunctionArgs<typeof api.recipeImports.getNextForReview>,
    "adminSecret"
>;

export async function getNextForReviewAction(
    args: GetNextForReviewArgs,
) {
    await requireAdminRequest();

    return await fetchQuery(
        api.recipeImports.getNextForReview,
        {
            ...args,
            adminSecret: getAdminSecret(),
        },
    );
}

type PostponeImportArgs = Omit<
    FunctionArgs<typeof api.recipeImports.postpone>,
    "adminSecret"
>;

export async function postponeImportAction(
    args: PostponeImportArgs,
) {
    await requireAdminRequest();

    await fetchMutation(
        api.recipeImports.postpone,
        {
            ...args,
            adminSecret: getAdminSecret(),
        },
    );
}

type ApproveImportArgs = Omit<
    FunctionArgs<typeof api.recipeImports.approve>,
    "adminSecret"
>;

export async function approveImportAction(
    args: ApproveImportArgs,
) {
    await requireAdminRequest();

    return await fetchAction(
        api.recipeImports.approve,
        {
            ...args,
            adminSecret: getAdminSecret(),
        },
    );
}

type AddSubstituteArgs = Omit<
    FunctionArgs<typeof api.recipeImports.addSubstitute>,
    "adminSecret"
>;

export async function addSubstituteAction(
    args: AddSubstituteArgs,
) {
    await requireAdminRequest();

    return await fetchMutation(
        api.recipeImports.addSubstitute,
        {
            ...args,
            adminSecret: getAdminSecret(),
        },
    );
}

type RemoveImportIngredientArgs = Omit<
    FunctionArgs<typeof api.recipeImports.removeIngredient>,
    "adminSecret"
>;

export async function removeImportIngredientAction(
    args: RemoveImportIngredientArgs,
) {
    await requireAdminRequest();

    await fetchMutation(
        api.recipeImports.removeIngredient,
        {
            ...args,
            adminSecret: getAdminSecret(),
        },
    );
}

type ApproveRecipeSubmissionArgs = Omit<
    FunctionArgs<typeof api.userDashboard.approveRecipeSubmission>,
    "adminSecret"
>;

export async function approveRecipeSubmissionAction(
    args: ApproveRecipeSubmissionArgs,
) {
    await requireAdminRequest();

    const recipeId = await fetchMutation(
        api.userDashboard.approveRecipeSubmission,
        {
            ...args,
            adminSecret: getAdminSecret(),
        },
    );

    revalidatePath("/");
    revalidatePath("/profile");
    revalidatePath("/admin/recipe-submissions");
    revalidatePath(`/recipe/${recipeId}`);

    return recipeId;
}

type RejectRecipeSubmissionArgs = Omit<
    FunctionArgs<typeof api.userDashboard.rejectRecipeSubmission>,
    "adminSecret"
>;

export async function rejectRecipeSubmissionAction(
    args: RejectRecipeSubmissionArgs,
) {
    await requireAdminRequest();

    const result = await fetchMutation(
        api.userDashboard.rejectRecipeSubmission,
        {
            ...args,
            adminSecret: getAdminSecret(),
        },
    );

    await deleteVideoOrQueue(result.videoKey);

    revalidatePath("/profile");
    revalidatePath("/admin/recipe-submissions");
}

type ApproveBlogSubmissionArgs = Omit<
    FunctionArgs<typeof api.userDashboard.approveBlogSubmission>,
    "adminSecret"
>;

export async function approveBlogSubmissionAction(
    args: ApproveBlogSubmissionArgs,
) {
    await requireAdminRequest();

    const blogId = await fetchMutation(
        api.userDashboard.approveBlogSubmission,
        {
            ...args,
            adminSecret: getAdminSecret(),
        },
    );

    revalidatePath("/");
    revalidatePath("/profile");
    revalidatePath("/admin/blog-submissions");

    return blogId;
}

type RejectBlogSubmissionArgs = Omit<
    FunctionArgs<typeof api.userDashboard.rejectBlogSubmission>,
    "adminSecret"
>;

export async function rejectBlogSubmissionAction(
    args: RejectBlogSubmissionArgs,
) {
    await requireAdminRequest();

    const result = await fetchMutation(
        api.userDashboard.rejectBlogSubmission,
        {
            ...args,
            adminSecret: getAdminSecret(),
        },
    );

    await deleteVideoOrQueue(result.videoKey);

    revalidatePath("/profile");
    revalidatePath("/admin/blog-submissions");
}

export async function deleteRecipeAction(recipeId: Id<"recipes">) {
    await requireAdminRequest();

    const result = await fetchMutation(api.recipes.deleteRecipe, {
        recipeId,
        adminSecret: getAdminSecret(),
    });

    await deleteVideoOrQueue(result.videoKey);

    revalidatePath("/");
    revalidatePath("/admin/recipes");
    revalidatePath(`/recipe/${recipeId}`);

    return {success: true};
}

export async function deleteRecipeSubmissionAction(submissionId: Id<"recipeSubmissions">) {
    const result = await fetchAuthMutation(
        api.userDashboard.deleteRecipeSubmission,
        {submissionId},
    );

    await deleteVideoOrQueue(result.videoKey);
    revalidatePath("/profile");
}

export async function deleteBlogSubmissionAction(submissionId: Id<"blogSubmissions">) {
    const result = await fetchAuthMutation(
        api.userDashboard.deleteBlogSubmission,
        {submissionId},
    );

    await deleteVideoOrQueue(result.videoKey);
    revalidatePath("/profile");
}

export async function deleteReportedCommentAction(args: {
    targetType: "recipe" | "blog";
    commentId: string;
}) {
    await requireAdminRequest();
    await fetchMutation(api.userDashboard.deleteReportedComment, {
        ...args,
        adminSecret: getAdminSecret(),
    });
    revalidatePath("/admin/comment-reports");
    revalidatePath("/");
}

export async function dismissCommentReportsAction(args: {
    targetType: "recipe" | "blog";
    commentId: string;
}) {
    await requireAdminRequest();
    await fetchMutation(api.userDashboard.dismissCommentReports, {
        ...args,
        adminSecret: getAdminSecret(),
    });
    revalidatePath("/admin/comment-reports");
}
