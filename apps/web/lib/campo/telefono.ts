/*
 * Llamar desde la app de campo (E4c fase 3, contratos/voz.md §3.12; maqueta aprobada: pantallas 23 a
 * 36). La lógica y los textos viven en `@iris/sync/campo` (`telefono.ts`): los comparte la app de
 * Android para que las dos ofrezcan y digan lo mismo.
 */
export {
    AVISOS_LLAMADA,
    duracionLlana,
    enlaceTelefono,
    filasLlamadas,
    finDeLlamada,
    formaEmpresa,
    horaLlamada,
    inicialesLlamada,
    numerosDeOrden,
    relojLlamada,
    senalDebil,
    TEXTOS_LLAMADA,
    textoDirectaAnotada,
    textoIndicadorTelefono,
    textoLlamadaTerminada,
    textoPieLlamada,
    textoSinEmpresa,
    type AvisoLlamada,
    type FilaLlamada,
    type FinLlamada,
    type Llamada,
    type NumeroOrden,
    type SinEmpresa,
} from "@iris/sync/campo";
