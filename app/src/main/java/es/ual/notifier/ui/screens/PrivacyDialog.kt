package es.ual.notifier.ui.screens

import android.app.AlarmManager
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import android.os.PowerManager
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import es.ual.notifier.BuildConfig
import es.ual.notifier.data.remote.UpdateChecker
import es.ual.notifier.notification.OpenLinkActivity
import es.ual.notifier.util.Constants
import kotlinx.coroutines.launch
import java.net.URLEncoder
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private const val PRIVACY_URL = "https://github.com/pablomartinez16/NotifAula/blob/main/PRIVACY.md"
private const val ISSUES_NEW_URL = "https://github.com/pablomartinez16/NotifAula/issues/new"

@Composable
fun PrivacyInfoDialog(onDismiss: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var checkingUpdate by remember { mutableStateOf(false) }
    var updateMessage by remember { mutableStateOf<String?>(null) }
    var copiedDiag by remember { mutableStateOf(false) }
    val diagSummary = remember { buildDiagnosticSummary(context) }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = {
            Text(
                "NotifAula v${BuildConfig.VERSION_NAME}",
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.Bold
            )
        },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Text(
                    "Aplicación no oficial",
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.Bold,
                    color = MaterialTheme.colorScheme.primary
                )
                Text(
                    "NotifAula es un proyecto estudiantil independiente y de código abierto (Licencia MIT). " +
                        "No está afiliada, patrocinada ni respaldada por la Universidad de Almería (UAL) ni por Anthology Inc. (Blackboard).",
                    style = MaterialTheme.typography.bodySmall
                )

                Text(
                    "Política de Privacidad",
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.Bold,
                    color = MaterialTheme.colorScheme.primary
                )
                Text(
                    "• Cero servidores externos: NotifAula no recopila, envía ni comparte datos personales con ningún servidor propio ni de terceros.\n" +
                        "• Sin acceso a tu contraseña: Te autenticas directamente en la web oficial (https://aulavirtual.ual.es) sin inyección de código.\n" +
                        "• Almacenamiento cifrado: La cookie de sesión se guarda únicamente en tu teléfono cifrada con AES-256 y se borra al cerrar sesión.\n" +
                        "• Actualizaciones anónimas: Solo consulta el número de versión pública en GitHub Releases sin enviar ningún dato.\n" +
                        "• Sin anuncios ni rastreadores.",
                    style = MaterialTheme.typography.bodySmall
                )

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        updateMessage ?: "Actualizaciones",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.weight(1f)
                    )
                    TextButton(
                        enabled = !checkingUpdate,
                        onClick = {
                            checkingUpdate = true
                            updateMessage = "Comprobando…"
                            scope.launch {
                                val info = UpdateChecker.checkForUpdate(context, force = true)
                                checkingUpdate = false
                                if (info != null) {
                                    updateMessage = "Nueva versión ${info.versionTag} disponible"
                                    OpenLinkActivity.openInBrowser(context, info.downloadUrl)
                                } else {
                                    updateMessage = "Tienes la última versión"
                                }
                            }
                        }
                    ) {
                        Text("Buscar", fontWeight = FontWeight.Bold)
                    }
                }

                Text(
                    "Diagnóstico (anónimo)",
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.Bold,
                    color = MaterialTheme.colorScheme.primary
                )
                Text(
                    diagSummary,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.End
                ) {
                    TextButton(onClick = {
                        val cm = context.getSystemService(ClipboardManager::class.java)
                        cm?.setPrimaryClip(ClipData.newPlainText("NotifAula diagnóstico", diagSummary))
                        copiedDiag = true
                    }) {
                        Text(if (copiedDiag) "Copiado" else "Copiar", fontWeight = FontWeight.Bold)
                    }
                    TextButton(onClick = {
                        val title = URLEncoder.encode("[Diagnóstico v${BuildConfig.VERSION_NAME}] ", "UTF-8")
                        val body = URLEncoder.encode(
                            "### Describe brevemente qué ocurrió:\n\n\n### Diagnóstico anónimo:\n```\n$diagSummary\n```",
                            "UTF-8"
                        )
                        OpenLinkActivity.openInBrowser(context, "$ISSUES_NEW_URL?title=$title&body=$body")
                    }) {
                        Text("Reportar en GitHub", fontWeight = FontWeight.Bold)
                    }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = onDismiss) {
                Text("Cerrar", fontWeight = FontWeight.Bold)
            }
        },
        dismissButton = {
            TextButton(onClick = {
                OpenLinkActivity.openInBrowser(context, PRIVACY_URL)
            }) {
                Text("Ver en GitHub")
            }
        }
    )
}

private fun buildDiagnosticSummary(context: Context): String {
    val prefs = context.getSharedPreferences(Constants.PREFS_NAME, Context.MODE_PRIVATE)
    val lastPoll = prefs.getLong(Constants.PREF_LAST_POLL, 0L)
    val lastError = prefs.getString(Constants.PREF_LAST_ERROR_HISTORY, null)
        ?: prefs.getString(Constants.PREF_LAST_ERROR, null)
    val lastErrorAt = prefs.getLong(Constants.PREF_LAST_ERROR_AT, 0L)
    val gapMin = prefs.getLong(Constants.PREF_LAST_ERROR_GAP_MINUTES, -1L)
    val lastRecovery = prefs.getLong(Constants.PREF_LAST_NETWORK_RECOVERY, 0L)

    val pm = context.getSystemService(PowerManager::class.java)
    val batteryUnrestricted = pm?.isIgnoringBatteryOptimizations(context.packageName) == true
    val am = context.getSystemService(AlarmManager::class.java)
    val exactAlarmsAllowed = Build.VERSION.SDK_INT < Build.VERSION_CODES.S ||
        am?.canScheduleExactAlarms() == true

    val sdf = SimpleDateFormat("dd/MM HH:mm", Locale("es", "ES"))
    fun fmt(ts: Long) = if (ts > 0L) sdf.format(Date(ts)) else "nunca"

    val errorLine = if (!lastError.isNullOrBlank()) {
        val gapText = if (gapMin >= 0L) " (tras ${gapMin} min sin éxito)" else ""
        "• Último fallo: $lastError · ${fmt(lastErrorAt)}$gapText"
    } else {
        "• Último fallo: ninguno"
    }

    return buildString {
        appendLine("• Versión: ${BuildConfig.VERSION_NAME} (Android ${Build.VERSION.RELEASE})")
        appendLine("• Último éxito: ${fmt(lastPoll)}")
        appendLine("• Última recuperación Wi-Fi/red: ${fmt(lastRecovery)}")
        appendLine(errorLine)
        appendLine("• Batería sin restricciones: ${if (batteryUnrestricted) "sí" else "no"}")
        append("• Alarmas exactas: ${if (exactAlarmsAllowed) "sí" else "no"}")
    }
}
