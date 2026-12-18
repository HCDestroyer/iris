package gt.horus.iris.llamada

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.util.Log
import java.net.HttpURLConnection
import java.net.URL
import org.json.JSONObject

// Los botones de la notificación que no abren la app: «Rechazar» (Iris le dice a la centralita que está
// ocupado, 486; sin sesión, con la clave del push de esta llamada) y «Silenciar» (la notificación sigue,
// sin timbre).
class TimbreReceptor : BroadcastReceiver() {
  override fun onReceive(ctx: Context, intent: Intent) {
    val t = Timbre.deIntent(intent) ?: return
    when (intent.action) {
      SILENCIAR -> {
        TimbreBus.silenciada = true
        TimbreNotificacion.mostrar(ctx, t, true)
      }
      RECHAZAR -> {
        TimbreNotificacion.quitar(ctx)
        TimbreBus.terminado(t, "rechazado")
        val pendiente = goAsync()
        Thread {
          try {
            rechazar(ctx, t)
          } finally {
            pendiente.finish()
          }
        }.start()
      }
    }
  }

  private fun rechazar(ctx: Context, t: Timbre) {
    // Solo HTTPS (la clave viaja en el cuerpo); http:// solo en una compilación de depuración (laboratorio).
    val depuracion = (ctx.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
    if (!t.urlRechazo.startsWith("https://") && !(depuracion && t.urlRechazo.startsWith("http://"))) {
      Log.w(TAG, "URL de rechazo no permitida")
      return
    }
    var conexion: HttpURLConnection? = null
    try {
      conexion = (URL(t.urlRechazo).openConnection() as HttpURLConnection).apply {
        requestMethod = "POST"
        connectTimeout = 10_000
        readTimeout = 10_000
        instanceFollowRedirects = false
        doOutput = true
        setRequestProperty("Content-Type", "application/json")
        setRequestProperty("Accept", "application/json")
      }
      val cuerpo = JSONObject().put("clave", t.clave).toString().toByteArray(Charsets.UTF_8)
      conexion.outputStream.use { it.write(cuerpo) }
      val codigo = conexion.responseCode
      if (codigo !in 200..299 && codigo != 410) Log.w(TAG, "Iris respondió $codigo al rechazar")
    } catch (e: Exception) {
      // Sin señal: la llamada deja de sonar aquí y en la centralita pasa al buzón cuando vence.
      Log.w(TAG, "No se pudo avisar el rechazo", e)
    } finally {
      conexion?.disconnect()
    }
  }

  companion object {
    const val RECHAZAR = "gt.horus.iris.llamada.RECHAZAR"
    const val SILENCIAR = "gt.horus.iris.llamada.SILENCIAR"
    private const val TAG = "LlamadaEntrante"
  }
}
