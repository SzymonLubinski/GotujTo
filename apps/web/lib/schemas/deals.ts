import z from "zod";
import {stores} from "@gotujto/shared/data/stableData";
import {dealCalendarDay} from "../dealDates";

export const dateTimeSchema = z.string().min(1, "Wybierz datę").refine(value => dealCalendarDay(value) !== null, {
    message: "Nieprawidłowa data",
});

export const dealSchema = z.object({
    productId: z.string(),
    groupId: z.string().optional(),
    store: z.enum(stores),
    promotionDescription: z.string().trim().max(280, "Opis może mieć maksymalnie 280 znaków").optional(),
    startsAt: dateTimeSchema,
    endsAt: dateTimeSchema,
}).superRefine((deal, ctx) => {
    if (!!deal.productId.trim() === !!deal.groupId?.trim()) {
        ctx.addIssue({code: "custom", path: ["productId"], message: "Wybierz produkt albo grupę produktów"});
    }
}).refine(deal => {
    const start = dealCalendarDay(deal.startsAt);
    const end = dealCalendarDay(deal.endsAt);
    return !start || !end || end >= start;
}, {
    path: ["endsAt"],
    message: "Data zakończenia nie może być wcześniejsza niż rozpoczęcia",
});

export const dealsFormSchema = z.object({
    deals: z.array(dealSchema).min(1, "Dodaj przynajmniej jedną promocję"),
});

export type DealsFormValues = z.infer<typeof dealsFormSchema>;
