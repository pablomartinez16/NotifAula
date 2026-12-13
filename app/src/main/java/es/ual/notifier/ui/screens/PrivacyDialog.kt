package es.ual.notifier.ui.screens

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
import kotlinx.coroutines.launch

private const val PRIVACY_URL = "https://github.com/pablomartinez16/NotifAula/blob/main/PRIVACY.md"

@Composable
fun PrivacyInfoDialog(onDismiss: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var checkingUpdate by remember { mutableStateOf(false) }
    var updateMessage by remember { mutableStateOf<String?>(null) }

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
