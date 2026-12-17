package gt.horus.iris.llamada

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat

// Servicio en primer plano de tipo micrófono mientras dura una llamada por la empresa: Android deja
// el micrófono abierto aunque la app pase a segundo plano. No graba ni toca el audio (eso lo hace
// WebRTC); solo muestra «Llamada en curso» y al tocarla vuelve a la app.
class LlamadaActivaServicio : Service() {
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val titulo = intent?.getStringExtra(EXTRA_TITULO) ?: "Llamada en curso"
    val texto = intent?.getStringExtra(EXTRA_TEXTO) ?: ""
    try {
      val tipo = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE else 0
      ServiceCompat.startForeground(this, ID_NOTIFICACION, notificacion(titulo, texto), tipo)
    } catch (e: RuntimeException) {
      // Android no dejó pasar a primer plano (la app ya no estaba al frente o sin el permiso): la
      // llamada sigue, solo sin esta protección.
      Log.w(TAG, "No se pudo iniciar el servicio de la llamada", e)
      stopSelf()
    }
    // Si Android lo mata, no se reinicia solo: sin llamada no tiene sentido.
    return START_NOT_STICKY
  }

  override fun onTaskRemoved(rootIntent: Intent?) {
    // Al cerrar la app desde recientes la llamada termina: el servicio también.
    stopForeground(STOP_FOREGROUND_REMOVE)
    stopSelf()
    super.onTaskRemoved(rootIntent)
  }

  private fun notificacion(titulo: String, texto: String): Notification {
    val gestor = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && gestor.getNotificationChannel(CANAL) == null) {
      val canal = NotificationChannel(CANAL, "Llamadas", NotificationManager.IMPORTANCE_LOW)
      canal.description = "La llamada en curso con el cliente"
      canal.setShowBadge(false)
      gestor.createNotificationChannel(canal)
    }
    val abrir = packageManager.getLaunchIntentForPackage(packageName)?.let {
      it.flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
      PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }
    return NotificationCompat.Builder(this, CANAL)
      .setContentTitle(titulo)
      .setContentText(texto)
      // Ícono de llamada del sistema (el de la app puede ser adaptable y no sirve en la barra de estado).
      .setSmallIcon(android.R.drawable.stat_sys_phone_call)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
      .setContentIntent(abrir)
      .build()
  }

  companion object {
    const val EXTRA_TITULO = "titulo"
    const val EXTRA_TEXTO = "texto"
    private const val CANAL = "iris-llamada"
    private const val ID_NOTIFICACION = 4701
    private const val TAG = "LlamadaActiva"
  }
}
