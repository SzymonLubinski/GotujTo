import z from "zod";
import {Id} from "@gotujto/convex/_generated/dataModel";
import {stores} from "@gotujto/shared/data/stableData";

export const dateTimeSchema = z.string().min(1, "Wybierz datę").refine(value => !Number.isNaN(new Date(value).getTime()), {
    message: "Nieprawidłowa data",
});

export const dealSchema = z.object({
    productId: z.custom<Id<"products">>(value => typeof value === "string" && value.trim().length > 0, "Wybierz produkt"),
    store: z.enum(stores),
    promotionDescription: z.string().trim().max(280, "Opis może mieć maksymalnie 280 znaków").optional(),
    startsAt: dateTimeSchema,
    endsAt: dateTimeSchema,
}).refine(deal => new Date(deal.endsAt).getTime() > new Date(deal.startsAt).getTime(), {
    path: ["endsAt"],
    message: "Data zakończenia musi być późniejsza niż rozpoczęcia",
});

export const dealsFormSchema = z.object({
    deals: z.array(dealSchema).min(1, "Dodaj przynajmniej jedną promocję"),
});

export type DealsFormValues = z.infer<typeof dealsFormSchema>;
