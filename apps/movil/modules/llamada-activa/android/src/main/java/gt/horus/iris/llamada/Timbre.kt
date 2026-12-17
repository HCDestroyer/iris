package gt.horus.iris.llamada

import android.content.Intent

// Una llamada de la centralita que suena en la app (contratos/voz.md §3.12, E4c fase 4). Viaja en los
// extras de cada intent de la notificación: si Android mata el proceso mientras suena, «Contestar» y
// «Rechazar» igual saben qué llamada era.
data class Timbre(
  val id: String,
  val titulo: String,
  val numero: String,
  // La clave del push: solo sirve para rechazar esta llamada mientras suena.
  val clave: String,
  // Hasta cuándo suena (milisegundos desde 1970).
  val venceEn: Long,
  // POST /api/v1/mensajeria/telefono/timbres/{id}/rechazar (lo arma la app con su URL de la API).
  val urlRechazo: String,
) {
  fun enIntent(intent: Intent): Intent = intent
    .putExtra(EXTRA_ID, id)
    .putExtra(EXTRA_TITULO, titulo)
    .putExtra(EXTRA_NUMERO, numero)
    .putExtra(EXTRA_CLAVE, clave)
    .putExtra(EXTRA_VENCE, venceEn)
    .putExtra(EXTRA_URL, urlRechazo)

  fun aMapa(accion: String?): Map<String, Any?> = mapOf(
    "id" to id,
    "titulo" to titulo,
    "numero" to numero,
    "clave" to clave,
    "venceEn" to venceEn.toDouble(),
    "accion" to (accion ?: "sonando"),
  )

  companion object {
    const val EXTRA_ID = "iris_timbre"
    const val EXTRA_TITULO = "iris_timbre_titulo"
    const val EXTRA_NUMERO = "iris_timbre_numero"
    const val EXTRA_CLAVE = "iris_timbre_clave"
    const val EXTRA_VENCE = "iris_timbre_vence"
    const val EXTRA_URL = "iris_timbre_url"
    const val EXTRA_ACCION = "iris_timbre_accion"

    fun deIntent(intent: Intent?): Timbre? {
      val id = intent?.getStringExtra(EXTRA_ID) ?: return null
      return Timbre(
        id = id,
        titulo = intent.getStringExtra(EXTRA_TITULO) ?: "",
        numero = intent.getStringExtra(EXTRA_NUMERO) ?: "",
        clave = intent.getStringExtra(EXTRA_CLAVE) ?: "",
        venceEn = intent.getLongExtra(EXTRA_VENCE, 0L),
        urlRechazo = intent.getStringExtra(EXTRA_URL) ?: "",
      )
    }
  }
}
