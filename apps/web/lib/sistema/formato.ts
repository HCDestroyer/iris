/** «512 B», «3,4 MB», «120 GB» (base 1024, como el servidor). */
export function bytes(n: number): string {
    if (!Number.isFinite(n) || n < 1024) return `${Math.max(0, Math.round(Number.isFinite(n) ? n : 0))} B`;
    const unidades = ["KB", "MB", "GB", "TB", "PB"] as const;
    let v = n;
    let i = -1;
    while (v >= 1024 && i < unidades.length - 1) {
        v /= 1024;
        i += 1;
    }
    const texto = v < 10 ? (Math.floor(v * 10) / 10).toLocaleString("es-GT", { maximumFractionDigits: 1 }) : Math.floor(v).toLocaleString("es-GT");
    return `${texto.replace(".", ",")} ${unidades[i]}`;
}

/** «48 %» (sin decimales si es entero; uno si no). */
export function porcentaje(p: number): string {
    const r = Math.round(p * 10) / 10;
    return `${r.toLocaleString("es-GT", { maximumFractionDigits: 1 }).replace(".", ",")} %`;
}

/** «8 s», «3 min», «2 h», «3 días» desde `iso` hasta `ahora`. */
export function desdeHace(iso: string, ahora: number): string {
    const ms = Date.parse(iso);
    if (Number.isNaN(ms)) return "";
    const s = Math.max(0, Math.floor((ahora - ms) / 1000));
    if (s < 60) return `${s} s`;
    if (s < 3600) return `${Math.floor(s / 60)} min`;
    if (s < 48 * 3600) return `${Math.floor(s / 3600)} h`;
    return `${Math.floor(s / 86400)} días`;
}

/** Tono de la barra de un disco: 80 % ámbar, 95 % rojo (decisión del PM). */
export function tonoDisco(p: number): "normal" | "aviso" | "error" {
    if (p >= 95) return "error";
    if (p >= 80) return "aviso";
    return "normal";
}
