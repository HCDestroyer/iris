/*
 * El audio del otro lado de una llamada del teléfono de Iris (panel y app de campo).
 *
 * Los navegadores solo dejan sonar audio después de un toque o clic, y el audio de la llamada llega
 * muchos `await` después (ticket, WebSocket, INVITE, ICE). Chrome de escritorio suele dejarlo; Safari
 * (iPhone y Mac), Firefox y Chrome de Android a veces no: «a veces escucho y a veces no». Por eso:
 *  - el elemento `<audio>` va en la página, con `playsinline` (en iPhone, si no, abre el reproductor);
 *  - se desbloquea dentro del toque de «Llamar», «Contestar» o «Permitir el micrófono»
 *    (`prepararAudioRemoto`);
 *  - si `play()` igual falla, queda «bloqueado»: suena con el siguiente toque o tecla, y la llamada
 *    muestra «Toca para activar el sonido» (`useAudioBloqueado`, `activarSonido`).
 */

type Oyente = () => void;

const oyentes = new Set<Oyente>();
const sonando = new Set<HTMLAudioElement>();
let preparado: HTMLAudioElement | null = null;
let bloqueado = false;

function avisar(b: boolean) {
    if (b === bloqueado) return;
    bloqueado = b;
    for (const o of oyentes) o();
}

function nuevoElemento(): HTMLAudioElement {
    const a = document.createElement("audio");
    a.autoplay = true;
    a.setAttribute("playsinline", "");
    a.setAttribute("data-slot", "audio-llamada");
    a.hidden = true;
    document.body.append(a);
    return a;
}

/** Dentro del toque: deja un elemento listo para sonar después. Sin fuente, `play` puede fallar: da igual. */
export function prepararAudioRemoto(): void {
    if (typeof document === "undefined") return;
    try {
        if (!preparado || sonando.has(preparado)) preparado = nuevoElemento();
        if (!preparado.isConnected) document.body.append(preparado);
        preparado.load();
        void preparado.play().catch(() => undefined);
    } catch {
        // El navegador no deja: se reintenta al sonar.
    }
}

function intentar(a: HTMLAudioElement) {
    void a.play().then(
        () => {
            if ([...sonando].every((x) => !x.paused)) avisar(false);
        },
        (e: unknown) => {
            // Solo el bloqueo del navegador; un `AbortError` (se cambió la fuente) no es un problema.
            if (e instanceof DOMException && e.name === "NotAllowedError" && sonando.has(a)) avisar(true);
        },
    );
}

/** Con el próximo toque o tecla, lo que esté bloqueado vuelve a intentar sonar. */
function alGesto() {
    if (bloqueado) activarSonido();
}

/** Lo llama un botón («Toca para activar el sonido») o cualquier gesto: dentro del gesto, vuelve a sonar. */
export function activarSonido(): void {
    for (const a of sonando) intentar(a);
}

/** Pone a sonar el audio de la llamada; devuelve cómo pararlo. */
export function reproducirRemoto(flujo: MediaStream): () => void {
    const a = preparado && !sonando.has(preparado) ? preparado : nuevoElemento();
    if (a === preparado) preparado = null;
    if (!a.isConnected) document.body.append(a);
    a.srcObject = flujo;
    sonando.add(a);
    if (sonando.size === 1) {
        document.addEventListener("pointerdown", alGesto, { capture: true });
        document.addEventListener("keydown", alGesto, { capture: true });
    }
    intentar(a);
    // Al empezar la llamada la pista llega muda (sin paquetes todavía): cuando el audio empieza a llegar,
    // se vuelve a pedir que suene (algunos navegadores dejan el elemento parado si `play` fue antes).
    const pistas = flujo.getAudioTracks();
    const alLlegar = () => {
        if (a.paused) intentar(a);
    };
    for (const p of pistas) p.addEventListener("unmute", alLlegar);
    return () => {
        for (const p of pistas) p.removeEventListener("unmute", alLlegar);
        a.pause();
        a.srcObject = null;
        sonando.delete(a);
        a.remove();
        if (sonando.size === 0) {
            document.removeEventListener("pointerdown", alGesto, { capture: true });
            document.removeEventListener("keydown", alGesto, { capture: true });
            avisar(false);
        }
    };
}

export function suscribirAudio(o: Oyente): () => void {
    oyentes.add(o);
    return () => oyentes.delete(o);
}

export const audioBloqueado = (): boolean => bloqueado;
