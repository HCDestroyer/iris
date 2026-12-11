import type { Metadata } from "next";
import { PaginaHistorialLlamadas } from "./historial";

export const metadata: Metadata = { title: "Historial de llamadas" };

export default function Pagina() {
    return <PaginaHistorialLlamadas />;
}
