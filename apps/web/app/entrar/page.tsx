import { Tarjeta } from "@iris/ui";
import type { Metadata } from "next";
import { Suspense } from "react";
import { FondoInicio, MarcaInicio, PieInicio } from "@/componentes/apariencia/inicio-sesion";
import { RefrescoApariencia } from "@/componentes/apariencia/proveedor-apariencia";
import { PieLegal } from "@/componentes/legal/pie-legal";
import { SelectorTema } from "@/componentes/selector-tema";
import { FormularioEntrar } from "./formulario-entrar";

export const metadata: Metadata = { title: "Iniciar sesión" };

export default function PaginaEntrar() {
    return (
        <FondoInicio>
            <RefrescoApariencia />
            <header className="flex items-center justify-end px-4 py-4 sm:px-6">
                <SelectorTema className="bg-[var(--iris-tarjeta)]" />
            </header>
            <main className="flex flex-1 items-start justify-center px-4 pt-2 pb-16 sm:items-center sm:pt-0">
                <Tarjeta className="grid w-full max-w-sm gap-6 p-6 sm:p-7">
                    <MarcaInicio />
                    <Suspense>
                        <FormularioEntrar />
                    </Suspense>
                </Tarjeta>
            </main>
            <PieInicio>
                <PieLegal />
                <span>Iris · familia Horus</span>
            </PieInicio>
        </FondoInicio>
    );
}
