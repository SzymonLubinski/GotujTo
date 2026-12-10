import z from "zod";
import {Id} from "@gotujto/convex/_generated/dataModel";
import {stores} from "@gotujto/shared/data/stableData";
import {dealCalendarDay} from "../dealDates";

export const dateTimeSchema = z.string().min(1, "Wybierz datę").refine(value => dealCalendarDay(value) !== null, {
    message: "Nieprawidłowa data",
});

export const dealSchema = z.object({
    productId: z.custom<Id<"products">>(value => typeof value === "string" && value.trim().length > 0, "Wybierz produkt"),
    store: z.enum(stores),
    promotionDescription: z.string().trim().max(280, "Opis może mieć maksymalnie 280 znaków").optional(),
    startsAt: dateTimeSchema,
    endsAt: dateTimeSchema,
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
