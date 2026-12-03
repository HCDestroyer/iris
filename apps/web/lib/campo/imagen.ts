// Compresión de fotos en el teléfono antes de guardarlas en la cola: lado mayor ≤ 1600 px y
// ~300 KB en JPEG. Lo puro (medidas, elección de calidad y elección de la vía de codificación con su
// plazo) se prueba en Node; el dibujo usa `createImageBitmap` + canvas del navegador (respeta la
// orientación EXIF).

export const LADO_MAXIMO = 1600;
export const BYTES_OBJETIVO = 300 * 1024;
const CALIDADES = [0.82, 0.72, 0.62, 0.52, 0.42];

/**
 * Plazo de cada codificación. Un JPEG de 1600 px tarda décimas de segundo aun en un teléfono
 * modesto: pasado el plazo, la vía se da por colgada y se usa la siguiente.
 */
export const PLAZO_CODIFICAR_MS = 4_000;

/** Medidas finales conservando la proporción, sin agrandar. */
export function dimensionesObjetivo(ancho: number, alto: number, maximo = LADO_MAXIMO): { ancho: number; alto: number } {
    const mayor = Math.max(ancho, alto);
    if (mayor <= maximo || mayor === 0) {
        return { ancho: Math.round(ancho), alto: Math.round(alto) };
    }
    const f = maximo / mayor;
    return { ancho: Math.max(1, Math.round(ancho * f)), alto: Math.max(1, Math.round(alto * f)) };
}

export type Codificador = (lado: number, calidad: number) => Promise<Blob>;

/**
 * Prueba calidades de mayor a menor (y, si aún no cabe, lado más chico) hasta quedar en
 * `objetivo` bytes; si nada cabe, devuelve el más chico logrado.
 */
export async function codificarConTope(codificar: Codificador, lado: number, objetivo = BYTES_OBJETIVO): Promise<Blob> {
    let mejor: Blob | null = null;
    for (const l of [lado, Math.round(lado * 0.8), Math.round(lado * 0.64)]) {
        for (const calidad of CALIDADES) {
            const blob = await codificar(l, calidad);
            if (!mejor || blob.size < mejor.size) {
                mejor = blob;
            }
            if (blob.size <= objetivo) {
                return blob;
            }
        }
    }
    if (!mejor) {
        throw new Error("No se pudo comprimir la foto");
    }
    return mejor;
}

/** Una forma de codificar el JPEG (`OffscreenCanvas.convertToBlob`, `toBlob`, `toDataURL`). */
export interface ViaJpeg {
    nombre: "offscreen" | "toBlob" | "toDataURL";
    codificar: (ancho: number, alto: number, calidad: number) => Promise<Blob>;
}

/** `promesa` o, si no termina en `ms`, un error (la promesa colgada se abandona). */
export function conPlazo<T>(promesa: Promise<T>, ms: number): Promise<T> {
    return new Promise<T>((resolver, rechazar) => {
        const temporizador = setTimeout(() => rechazar(new Error(`La codificación no terminó en ${ms} ms`)), ms);
        promesa.then(
            (valor) => {
                clearTimeout(temporizador);
                resolver(valor);
            },
            (error: unknown) => {
                clearTimeout(temporizador);
                rechazar(error instanceof Error ? error : new Error(String(error)));
            },
        );
    });
}

/**
 * Codifica con la primera vía que responda a tiempo y con un JPEG de verdad. Una vía que se cuelga,
 * falla o entrega otro formato (un navegador que no sabe JPEG devuelve PNG) se descarta para el resto
 * de esta foto: el plazo se espera una sola vez por vía, no en cada calidad. Si ninguna sirve, falla
 * con el último error (la pantalla lo muestra y la foto no se guarda a medias).
 */
export function codificadorConAlternativas(vias: readonly ViaJpeg[], plazoMs = PLAZO_CODIFICAR_MS, alDescartar?: (via: ViaJpeg["nombre"], error: Error) => void) {
    let indice = 0;
    return async (ancho: number, alto: number, calidad: number): Promise<Blob> => {
        let ultimo: Error = new Error("El navegador no permite procesar la foto");
        while (indice < vias.length) {
            const via = vias[indice] as ViaJpeg;
            try {
                const blob = await conPlazo(via.codificar(ancho, alto, calidad), plazoMs);
                if (blob.type !== "image/jpeg" || blob.size === 0) {
                    throw new Error(`La vía ${via.nombre} entregó «${blob.type || "sin tipo"}» en lugar de JPEG`);
                }
                return blob;
            } catch (e) {
                ultimo = e instanceof Error ? e : new Error(String(e));
                alDescartar?.(via.nombre, ultimo);
                indice += 1;
            }
        }
        throw ultimo;
    };
}

export interface FotoComprimida {
    bytes: Uint8Array;
    mime: "image/jpeg";
    ancho: number;
    alto: number;
}

/** Bytes de un `data:` URL en base64 (lo que entrega `toDataURL`). */
function blobDeDataUrl(url: string, mime: string): Blob {
    const prefijo = `data:${mime};base64,`;
    if (!url.startsWith(prefijo)) {
        // Otro formato (el navegador no sabe codificar `mime`): `codificadorConAlternativas` lo rechaza.
        return new Blob([], { type: url.slice(5, url.indexOf(";")) });
    }
    const binario = atob(url.slice(prefijo.length));
    const bytes = new Uint8Array(binario.length);
    for (let i = 0; i < binario.length; i += 1) {
        bytes[i] = binario.charCodeAt(i);
    }
    return new Blob([bytes], { type: mime });
}

/**
 * Las vías del navegador, de la mejor a la de último recurso:
 *
 * 1. `OffscreenCanvas.convertToBlob`: devuelve una promesa y no bloquea la pantalla.
 * 2. `canvas.toBlob`: tampoco bloquea, pero Chromium a veces nunca llama al callback (#324, la
 *    firma); por eso va con plazo y no es la primera.
 * 3. `canvas.toDataURL`: síncrona, siempre termina, pero en una foto grande traba el teléfono un
 *    momento y pasa por base64: solo si las otras dos se colgaron o fallaron.
 */
/**
 * Suelta la memoria del lienzo en cuanto se codificó: Safari en iOS tiene un tope total de memoria
 * para lienzos y una foto de 1600 px por cada calidad probada lo alcanza si se espera al recolector.
 * Un `toBlob` colgado nunca llega aquí: ese lienzo lo libera el recolector cuando se abandona.
 */
function liberar(canvas: HTMLCanvasElement | OffscreenCanvas) {
    canvas.width = 0;
    canvas.height = 0;
}

function viasDelNavegador(imagen: ImageBitmap): ViaJpeg[] {
    const lienzo = (ancho: number, alto: number) => {
        const canvas = document.createElement("canvas");
        canvas.width = ancho;
        canvas.height = alto;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
            throw new Error("El navegador no permite procesar la foto");
        }
        ctx.drawImage(imagen, 0, 0, ancho, alto);
        return canvas;
    };
    const vias: ViaJpeg[] = [];
    if (typeof OffscreenCanvas !== "undefined" && typeof OffscreenCanvas.prototype.convertToBlob === "function") {
        vias.push({
            nombre: "offscreen",
            codificar: async (ancho, alto, calidad) => {
                const canvas = new OffscreenCanvas(ancho, alto);
                const ctx = canvas.getContext("2d");
                if (!ctx) {
                    throw new Error("El navegador no permite procesar la foto fuera de pantalla");
                }
                ctx.drawImage(imagen, 0, 0, ancho, alto);
                try {
                    return await canvas.convertToBlob({ type: "image/jpeg", quality: calidad });
                } finally {
                    liberar(canvas);
                }
            },
        });
    }
    vias.push(
        {
            nombre: "toBlob",
            codificar: (ancho, alto, calidad) => {
                const canvas = lienzo(ancho, alto);
                return new Promise<Blob>((resolver, rechazar) =>
                    canvas.toBlob(
                        (b) => {
                            liberar(canvas);
                            if (b) resolver(b);
                            else rechazar(new Error("No se pudo comprimir la foto"));
                        },
                        "image/jpeg",
                        calidad,
                    ),
                );
            },
        },
        {
            nombre: "toDataURL",
            codificar: async (ancho, alto, calidad) => {
                const canvas = lienzo(ancho, alto);
                try {
                    return blobDeDataUrl(canvas.toDataURL("image/jpeg", calidad), "image/jpeg");
                } finally {
                    liberar(canvas);
                }
            },
        },
    );
    return vias;
}

/** Comprime una foto de la cámara (solo navegador). */
export async function comprimirFoto(archivo: Blob): Promise<FotoComprimida> {
    const imagen = await createImageBitmap(archivo, { imageOrientation: "from-image" });
    try {
        const lado = Math.min(LADO_MAXIMO, Math.max(imagen.width, imagen.height));
        const codificar = codificadorConAlternativas(viasDelNavegador(imagen), PLAZO_CODIFICAR_MS, (via, error) => console.warn(`Foto: se descarta la vía ${via}`, error.message));
        let medidas = { ancho: imagen.width, alto: imagen.height };
        const blob = await codificarConTope(async (l, calidad) => {
            medidas = dimensionesObjetivo(imagen.width, imagen.height, l);
            return await codificar(medidas.ancho, medidas.alto, calidad);
        }, lado);
        return { bytes: new Uint8Array(await blob.arrayBuffer()), mime: "image/jpeg", ...medidas };
    } finally {
        imagen.close();
    }
}
