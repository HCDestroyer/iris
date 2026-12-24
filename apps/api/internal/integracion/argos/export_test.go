package argos

// FijarTrasLeerEmpresaWebhook pone un hook que corre justo después de leer la empresa de un webhook
// (para intercalar una relectura concurrente en las pruebas). Devuelve cómo quitarlo.
func FijarTrasLeerEmpresaWebhook(f func()) func() {
	anterior := trasLeerEmpresaWebhook
	trasLeerEmpresaWebhook = f
	return func() { trasLeerEmpresaWebhook = anterior }
}
