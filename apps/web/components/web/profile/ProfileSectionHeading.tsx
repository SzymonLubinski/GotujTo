import type {LucideIcon} from "lucide-react";

export function ProfileSectionHeading({icon: Icon, title, description}: {icon: LucideIcon; title: string; description?: string}) {
    return <div><div className="flex items-center gap-2 text-lime-300"><Icon className="size-4" /><span className="text-sm font-medium">Profil</span></div><h2 className="mt-2 text-2xl font-bold">{title}</h2>{description && <p className="mt-2 text-sm leading-6 text-zinc-400">{description}</p>}</div>;
}
