import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/** Une clases de Tailwind resolviendo conflictos (el `cn` de shadcn/ui). */
export function cn(...entradas: ClassValue[]): string {
    return twMerge(clsx(entradas));
}

/** Sin tildes ni mayúsculas, para comparar lo escrito con un texto. */
export function normalizarBusqueda(texto: string): string {
    return texto.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
}

/** ¿Cada palabra de lo escrito aparece en alguno de los textos? Sin texto, sí. */
export function coincideBusqueda(textos: readonly (string | null | undefined)[], escrito: string): boolean {
    const t = normalizarBusqueda(escrito);
    if (!t) return true;
    const pajar = normalizarBusqueda(textos.filter(Boolean).join(" "));
    return t.split(/\s+/).every((palabra) => pajar.includes(palabra));
}
