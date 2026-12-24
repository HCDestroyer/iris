// ESLint del panel (configuración plana). Reglas de CLAUDE.md §10: TypeScript estricto sin
// `any`, nada de controles crudos (<button>, <input>, <select>, <textarea>, <table>, <dialog>,
// <details>, <progress>, <meter>, ni armados con createElement o con roles a mano) fuera de packages/ui y nada de importar HeroUI directo: todo pasa por los envoltorios de
// @iris/ui (docs/ui/guia.md, «HeroUI primero»).
import js from "@eslint/js";
import nextPlugin from "@next/eslint-plugin-next";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

// Elemento crudo → envoltorio de @iris/ui que lo reemplaza (HeroUI por dentro).
const EQUIVALENTE = {
    button: "Boton",
    input: "Campo o Entrada",
    select: "Selector",
    textarea: "AreaTexto",
    table: "Tabla",
    dialog: "Dialogo, DialogoConfirmar u Hoja",
    details: "Desplegable",
    summary: "Desplegable",
    progress: "BarraProgreso",
    meter: "Medidor",
};
// Los que también se pueden armar sin JSX (`createElement("table")`, `const Etiqueta = "table"`).
const ETIQUETAS_DINAMICAS = ["button", "input", "select", "textarea", "table", "dialog", "details"];

// Rol hecho a mano → envoltorio que ya lo trae.
const ROLES = {
    progressbar: "BarraProgreso",
    meter: "Medidor",
    radiogroup: "GrupoSegmentado, GrupoOpciones o ListaEleccion",
    radio: "GrupoSegmentado, GrupoOpciones o ListaEleccion",
    dialog: "Dialogo, Hoja o PanelEmergente",
};

// Forma del contenido (docs/ui/guia.md, regla 7): dentro de una tarjeta, las filas se separan con una
// línea (`divide-y divide-separador`), no con una caja con borde cada una. Las pantallas de la lista
// de abajo todavía las tienen: se corrigen con el rediseño de cada pantalla y salen de la lista.
const filaConCaja = {
    selector: "JSXOpeningElement[name.name='li'] > JSXAttribute[name.name='className'][value.value=/rounded-(md|lg|xl|2xl) border/]",
    message: "Una fila no lleva su propia caja con borde: sepáralas con `divide-y divide-separador` o usa ListaFilas/FilaLista de @iris/ui (docs/ui/guia.md, forma del contenido).",
};
const pantallasConFilasEnCaja = [
    "app/campo/_componentes/acciones-orden.tsx",
    "app/(panel)/tecnicos/\\[id\\]/ficha-tecnico.tsx",
    "app/(panel)/administracion/asistente/visitas/formulario.tsx",
    "app/(panel)/administracion/plantillas/\\[id\\]/detalle-plantilla.tsx",
    "app/(panel)/administracion/horarios/formulario.tsx",
    "app/(panel)/administracion/colas/formulario.tsx",
    "app/(panel)/administracion/plantillas-whatsapp/formulario.tsx",
    "app/(panel)/administracion/integraciones/argos/vuelta/vuelta.tsx",
    "app/(panel)/administracion/numeros/\\[id\\]/compartir/compartir.tsx",
    "app/(panel)/administracion/numeros/\\[id\\]/configurar/bot.tsx",
    "app/soporte/(cliente)/\\[id\\]/detalle-caso.tsx",
    "componentes/cuenta/vinculos-sso.tsx",
    "componentes/plantillas/editor.tsx",
    "componentes/usuarios/crear-usuario.tsx",
    "componentes/manuales/cargar-inicio.tsx",
    "componentes/conversaciones/boletas.tsx",
];

// Campo de texto de @iris/ui (`<Campo>`, `<Entrada>` o `<UI.Campo>`) y el valor de un atributo
// como texto, expresión o plantilla sin huecos.
const CAMPO_TEXTO = "JSXOpeningElement:matches([name.name=/^(Campo|Entrada)$/], [name.property.name=/^(Campo|Entrada)$/])";
const TIPOS_FECHA = "/^(date|time|datetime-local|month|week)$/";
const EJEMPLO_FECHA_HORA =
    "/^([HhAaDdMm]{2}:[Mm]{2}|[Aa]{4}-[Mm]{2}-[Dd]{2}|[Dd]{2}\\/[Mm]{2}\\/[Aa]{4}|[0-9]{1,2}:[0-9]{2}|[0-9]{4}-[0-9]{2}-[0-9]{2}|[0-9]{2}\\/[0-9]{2}\\/[0-9]{4})$/";
const valorAtributo = (patron) =>
    `[value.value=${patron}], [value.expression.value=${patron}], [value.expression.type='TemplateLiteral'][value.expression.expressions.length=0][value.expression.quasis.0.value.raw=${patron}]`;

const elementosCrudos = [
    ...Object.entries(EQUIVALENTE).map(([nombre, envoltorio]) => ({
        selector: `JSXOpeningElement[name.name='${nombre}']`,
        message: `Nada de <${nombre}> crudo fuera de packages/ui: usa ${envoltorio} de @iris/ui (HeroUI por dentro).`,
    })),
    ...ETIQUETAS_DINAMICAS.flatMap((nombre) => [
        {
            selector: `CallExpression:matches([callee.name='createElement'], [callee.property.name='createElement'])[arguments.0.value='${nombre}']`,
            message: `Nada de createElement("${nombre}") fuera de packages/ui: usa ${EQUIVALENTE[nombre]} de @iris/ui.`,
        },
        {
            selector: `VariableDeclarator[init.value='${nombre}']`,
            message: `Nada de guardar la etiqueta "${nombre}" para dibujarla después: usa ${EQUIVALENTE[nombre]} de @iris/ui.`,
        },
    ]),
    ...Object.entries(ROLES).map(([rol, envoltorio]) => ({
        selector: `JSXAttribute[name.name='role']:matches([value.value='${rol}'], [value.expression.value='${rol}'])`,
        message: `Nada de role="${rol}" hecho a mano fuera de packages/ui: usa ${envoltorio} de @iris/ui.`,
    })),
    // Fecha y hora con sus campos del sistema visual (HeroUI `DatePicker` y `TimeField`), nunca con un
    // campo de texto: ni `type="date|time"` ni un texto de ejemplo que pida escribir la forma (como
    // texto, expresión o plantilla, y también `UI.Campo`).
    {
        selector: `${CAMPO_TEXTO} > JSXAttribute[name.name='type']:matches(${valorAtributo(TIPOS_FECHA)})`,
        message: "Fecha u hora con un campo de texto: usa CampoFecha o CampoHora de @iris/ui (docs/ui/guia.md, «Campos de HeroUI»).",
    },
    {
        selector: `${CAMPO_TEXTO} > JSXAttribute[name.name='placeholder']:matches(${valorAtributo(EJEMPLO_FECHA_HORA)})`,
        message: "Un campo de texto que pide escribir una hora o una fecha («08:00», «AAAA-MM-DD»): usa CampoHora o CampoFecha de @iris/ui.",
    },
    {
        selector: "ImportExpression[source.value=/^(@heroui\\/|react-aria|@react-aria\\/|@react-stately\\/)/]",
        message: "Nada de import() de HeroUI o React Aria fuera de packages/ui: usa el envoltorio de @iris/ui (docs/ui/guia.md).",
    },
];

// Las pantallas nunca importan HeroUI (ni React Aria, que es lo que HeroUI envuelve): si falta una
// pieza, se agrega a packages/ui con nombre en español.
const importsProhibidos = {
    patterns: [
        { group: ["@heroui/*"], message: "Importa de @iris/ui, nunca de @heroui/*: si falta una pieza, agrégala a packages/ui (docs/ui/guia.md)." },
        {
            group: ["react-aria", "react-aria/*", "react-aria-components", "react-aria-components/*", "@react-aria/*", "@react-stately/*"],
            message: "Importa de @iris/ui: React Aria llega por los envoltorios de HeroUI en packages/ui.",
        },
    ],
};

export default tseslint.config(
    {
        ignores: [".next/**", "node_modules/**", "playwright-report/**", "test-results/**", "next-env.d.ts", "public/sw.js*", "public/swe-worker-*.js"],
    },
    // Un `eslint-disable` que ya no tapa nada es un error: no quedan llaves abiertas para saltar las reglas.
    { linterOptions: { reportUnusedDisableDirectives: "error" } },
    js.configs.recommended,
    ...tseslint.configs.strict,
    {
        files: ["**/*.{ts,tsx,mjs}"],
        languageOptions: { globals: { ...globals.browser, ...globals.node } },
        plugins: { "@next/next": nextPlugin, "react-hooks": reactHooks },
        rules: {
            ...nextPlugin.configs.recommended.rules,
            ...nextPlugin.configs["core-web-vitals"].rules,
            ...reactHooks.configs.recommended.rules,
            "@typescript-eslint/no-explicit-any": "error",
            "@typescript-eslint/consistent-type-imports": "error",
            "no-restricted-syntax": ["error", ...elementosCrudos, filaConCaja],
            "no-restricted-imports": ["error", importsProhibidos],
        },
    },
    {
        files: pantallasConFilasEnCaja,
        rules: { "no-restricted-syntax": ["error", ...elementosCrudos] },
    },
);
