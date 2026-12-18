package campo

// Ganchos para las pruebas de vivo.go (solo se compilan con las pruebas).

// FijarAntesDeAvisar: se llama por cada fila tomada de la cola; un error hace fallar esa tanda.
func (m *Modulo) FijarAntesDeAvisar(fn func(entidad string, id int64) error) { m.antesDeAvisar = fn }

// FijarAlLeerVivo: se llama al entrar (true) y salir (false) de cada turno del semáforo de lecturas.
func (m *Modulo) FijarAlLeerVivo(fn func(entrar bool)) { m.alLeerVivo = fn }

// AvisarTodosLocal despierta todos los flujos como un NOTIFY "*" (el LISTEN se reconectó).
func (m *Modulo) AvisarTodosLocal() { m.difusor.avisar("*") }
