package demo

import "context"

// MarcarEmpresaCon corre empresas.marcar_demo con el contexto dado (para probar que solo la consola
// puede).
func MarcarEmpresaCon(ctx context.Context, in EntradaMarcarEmpresa) (ResultadoMarcarEmpresa, error) {
	return marcarEmpresa.Ejecutar(ctx, in)
}
