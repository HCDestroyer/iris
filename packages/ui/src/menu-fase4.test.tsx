import { ClipboardList, LifeBuoy, MessagesSquare } from "lucide-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MenuCuenta } from "./componentes/menu-cuenta";
import { FilaCuentaMenu } from "./componentes/menu-completo";
import { MenuIsla } from "./componentes/menu-isla";

describe("menú de la fase 4", () => {
    it("en la isla compacta los grupos de todos los días van a la vista, separados por una línea", () => {
        const html = renderToStaticMarkup(
            <MenuIsla
                compacta
                alAlternar={() => undefined}
                marca={null}
                grupos={[
                    { id: "atencion", etiqueta: "Atención", diario: true, entradas: [{ href: "/tickets", etiqueta: "Tickets", icono: LifeBuoy }, { href: "/conversaciones", etiqueta: "Conversaciones", icono: MessagesSquare }] },
                    { id: "negocio", etiqueta: "Negocio", entradas: [{ href: "/a", etiqueta: "A", icono: ClipboardList }, { href: "/b", etiqueta: "B", icono: ClipboardList }] },
                ]}
            />,
        );
        expect(html).toContain('data-slot="grupo-diario-riel"');
        expect(html).toContain('aria-label="Tickets"');
        expect(html).toContain('aria-label="Conversaciones"');
        // Negocio sigue como un grupo que se abre al lado.
        expect(html).toContain('aria-label="Negocio: abrir el grupo"');
    });

    it("la fila de la cuenta de «Más» dice quién eres y abre el perfil", () => {
        const html = renderToStaticMarkup(<FilaCuentaMenu nombre="Ana López" detalle="Admin · Cable Norte" avatar={<span />} alPresionar={() => undefined} />);
        expect(html).toContain('aria-label="Tu perfil: Ana López"');
        expect(html).toContain("Admin · Cable Norte");
    });

    it("con `cajon` el botón de la cuenta abre un diálogo (el cajón del perfil), no un panel colgado", () => {
        const html = renderToStaticMarkup(<MenuCuenta cajon nombre="Ana López" opciones={[]} alCerrarSesion={() => undefined} />);
        expect(html).toContain('aria-haspopup="dialog"');
        expect(html).toContain('aria-expanded="false"');
    });
});
