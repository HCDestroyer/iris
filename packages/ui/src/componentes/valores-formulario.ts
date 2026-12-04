import type { ValorCampo } from "./isla-dinamica";

/*
 * «Descartado · Deshacer» (isla dinámica): antes de descartar se leen los valores del `<form>` (los
 * controles con `name`, como los registra react-hook-form) y, al deshacer, se vuelven a poner con
 * los eventos nativos de siempre (`input`/`change` o un clic en casillas y radios), así el
 * formulario los toma como si la persona los hubiera escrito. Solo en memoria; las contraseñas y
 * los archivos no se guardan.
 */

type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

const SIN_GUARDAR = new Set(["password", "file", "hidden", "submit", "button", "reset", "image"]);
const AUTOCOMPLETADO_SECRETO = new Set(["new-password", "current-password", "one-time-code"]);

function controles(form: HTMLFormElement): Control[] {
    return [...form.elements].filter(
        (e): e is Control =>
            (e instanceof HTMLInputElement || e instanceof HTMLSelectElement || e instanceof HTMLTextAreaElement) &&
            e.name !== "" &&
            !e.disabled &&
            // Un secreto (`data-secreto`: contraseñas, tokens) nunca se guarda, esté oculto o a la vista.
            !e.hasAttribute("data-secreto") &&
            // Tampoco lo que el navegador trata como contraseña o código de un solo uso.
            !AUTOCOMPLETADO_SECRETO.has((e.getAttribute("autocomplete") ?? "").trim().toLowerCase()) &&
            !(e instanceof HTMLInputElement && SIN_GUARDAR.has(e.type)),
    );
}

/** Los valores de los controles con `name` del formulario (en orden, por nombre e índice). */
export function leerValores(form: HTMLFormElement): ValorCampo[] {
    const vistos = new Map<string, number>();
    return controles(form).map((c) => {
        const indice = vistos.get(c.name) ?? 0;
        vistos.set(c.name, indice + 1);
        const marca = c instanceof HTMLInputElement && (c.type === "checkbox" || c.type === "radio");
        return { nombre: c.name, indice, tipo: marca ? "marca" : "texto", valor: c.value, marcado: marca ? c.checked : false };
    });
}

function ponerValor(control: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, valor: string) {
    const prototipo = control instanceof HTMLSelectElement ? HTMLSelectElement.prototype : control instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototipo, "value")?.set?.call(control, valor);
    control.dispatchEvent(new Event("input", { bubbles: true }));
    control.dispatchEvent(new Event("change", { bubbles: true }));
}

/**
 * Lo elegido que no vive en un control con `name` (p. ej. el cliente de `SelectorCliente`) no se
 * puede devolver: la pieza lo marca con `data-sin-restaurar="Vuelve a elegir el cliente"` y, tras
 * «Deshacer», se avisa.
 */
export function avisosSinRestaurar(form: HTMLFormElement): string[] {
    return [...new Set([...form.querySelectorAll<HTMLElement>("[data-sin-restaurar]")].map((e) => e.dataset.sinRestaurar ?? "").filter(Boolean))];
}

/** Vuelve a poner los valores leídos con `leerValores`. Devuelve cuántos cambió. */
export function aplicarValores(form: HTMLFormElement, valores: readonly ValorCampo[]): number {
    const porNombre = new Map<string, Control[]>();
    for (const c of controles(form)) porNombre.set(c.name, [...(porNombre.get(c.name) ?? []), c]);
    let cambiados = 0;
    for (const v of valores) {
        const control = porNombre.get(v.nombre)?.[v.indice];
        if (!control) continue;
        if (v.tipo === "marca" && control instanceof HTMLInputElement) {
            // Un radio no se desmarca con un clic: se marca el que estaba (y los demás se sueltan solos).
            if (v.marcado ? !control.checked : control.checked && control.type === "checkbox") {
                control.click();
                cambiados += 1;
            }
        } else if (control.value !== v.valor) {
            ponerValor(control, v.valor);
            cambiados += 1;
        }
    }
    return cambiados;
}
