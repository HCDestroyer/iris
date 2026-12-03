import { MarkdownManual, type RutaClave } from "./markdown";

/**
 * El contenido de una sección del manual: lo usan la página (`/manual/<clave>`, `/campo/manual/<pantalla>`)
 * y la ayuda en contexto del «?» (`AyudaManual`). En la ayuda el título va en la cabecera del panel,
 * así que se omite aquí (`sinTitulo`): un mismo dato, una sola vez.
 */
export function ContenidoManual({ fuente, ruta, sinTitulo = false }: { fuente: string; ruta: RutaClave; sinTitulo?: boolean }) {
    return (
        <article data-manual="pagina">
            <MarkdownManual fuente={fuente} ruta={ruta} sinTitulo={sinTitulo} />
        </article>
    );
}
