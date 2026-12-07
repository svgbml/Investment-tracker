package nl.svgbml.investeringstracker

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private val Mono = FontFamily(
    Font(R.font.jbm_regular, FontWeight.Normal),
    Font(R.font.jbm_medium, FontWeight.Medium),
    Font(R.font.jbm_semibold, FontWeight.SemiBold),
)
private val Achter = Color(0xFF08090B)
private val Tekst = Color.White
private val Label = Color(0x9EFFFFFF)
private val Lijn = Color(0x24FFFFFF)
private val Tegel = Color(0x1AFFFFFF)
private val Op = Color(0xFF4CD995)
private val Neer = Color(0xFFFF7B66)

/** Het enige scherm: koppelen via een link van de site, of met de hand de Worker en de code plakken. */
class KoppelActivity : ComponentActivity() {
    private var melding by mutableStateOf<String?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        verwerk(intent)
        // Bij openen: de ketting weer starten als Android hem had gestopt, en meteen verversen
        kotlinx.coroutines.MainScope().launch {
            if (Opslag.lees(applicationContext).gekoppeld) { Verversen.plan(applicationContext); Verversen.nu(applicationContext) }
        }
        setContent { Scherm() }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        verwerk(intent)
    }

    /** investeringstracker://koppel?w=<worker-origin>&t=<code> */
    private fun verwerk(i: Intent?) {
        val u: Uri = i?.data ?: return
        if (u.scheme != "investeringstracker" || u.host != "koppel") return
        koppel(u.getQueryParameter("w"), u.getQueryParameter("t"))
        setIntent(Intent(this, KoppelActivity::class.java)) // de code niet in de intent laten staan
    }

    private fun koppel(w: String?, t: String?) {
        val worker = Opslag.workerAdres(w)
        val code = Opslag.geldigeCode(t)
        if (worker == null) { melding = "Het adres van de Worker moet met https:// beginnen."; return }
        if (code == null) { melding = "Deze code klopt niet. Maak een nieuwe op de site."; return }
        melding = "Gekoppeld. De cijfers worden opgehaald."
        kotlinx.coroutines.MainScope().launch {
            Opslag.koppel(applicationContext, worker, code)
            Verversen.plan(applicationContext)
            Verversen.nu(applicationContext)
            Widgets.allesBijwerken(applicationContext)
        }
    }

    @Composable
    private fun Scherm() {
        val s by Opslag.stroom(this).collectAsState(initial = Stand())
        val scope = rememberCoroutineScope()
        var adres by remember { mutableStateOf("") }
        var code by remember { mutableStateOf("") }
        Box(Modifier.fillMaxSize().background(Achter).safeDrawingPadding()) {
            Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                T("Investeringstracker", 22, FontWeight.SemiBold)
                T("Widgets met de stand van je portefeuille. De app leest alleen een paar getallen.", 13, kleur = Label)
                Vak {
                    T("Status", 11, kleur = Label)
                    when {
                        s.ingetrokken -> T("De code is ingetrokken. Koppel de app opnieuw.", 15, FontWeight.SemiBold, Neer)
                        s.worker == null -> T("Niet gekoppeld", 15, FontWeight.SemiBold)
                        else -> {
                            T("Gekoppeld met " + s.worker!!.removePrefix("https://"), 15, FontWeight.SemiBold, Op)
                            T("Laatst bijgewerkt: " + (if (s.bijgewerkt > 0) SimpleDateFormat("d MMM HH:mm", Locale.forLanguageTag("nl-NL")).format(Date(s.bijgewerkt)) else "nog niet"), 13)
                        }
                    }
                    s.fout?.let { if (!s.ingetrokken) T(it, 13, kleur = Neer) }
                    melding?.let { T(it, 13, kleur = Label) }
                }
                if (s.worker != null) {
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        Knop("Nu verversen", Modifier.weight(1f)) { Verversen.nu(applicationContext); melding = "Bezig met verversen." }
                        Knop("Ontkoppelen", Modifier.weight(1f)) {
                            scope.launch {
                                Opslag.ontkoppel(applicationContext)
                                Verversen.stop(applicationContext)
                                Widgets.allesBijwerken(applicationContext)
                                melding = "Ontkoppeld."
                            }
                        }
                    }
                }
                Spacer(Modifier.height(6.dp))
                T("Koppelen", 11, kleur = Label)
                T("Open op de site Instellingen → Als app installeren → Android-app met widgets en tik op de link. Lukt dat niet, plak dan hieronder het adres van je Worker en de code.", 13)
                Veld("Adres van de Worker (https://…)", adres) { adres = it }
                Veld("Code", code, verborgen = true) { code = it }
                Knop("Koppel", Modifier.fillMaxWidth()) { koppel(adres, code); code = "" }
            }
        }
    }

    @Composable
    private fun T(t: String, sp: Int, w: FontWeight = FontWeight.Normal, kleur: Color = Tekst) =
        androidx.compose.foundation.text.BasicText(t, style = TextStyle(fontFamily = Mono, fontSize = sp.sp, fontWeight = w, color = kleur))

    @Composable
    private fun Vak(inhoud: @Composable () -> Unit) =
        Column(Modifier.fillMaxWidth().background(Tegel, RoundedCornerShape(11.dp)).padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) { inhoud() }

    @Composable
    private fun Knop(t: String, mod: Modifier, klik: () -> Unit) =
        Box(mod.background(Tegel, RoundedCornerShape(11.dp)).clickable(onClick = klik).padding(vertical = 12.dp, horizontal = 14.dp)) { T(t, 14, FontWeight.SemiBold) }

    @Composable
    private fun Veld(hint: String, waarde: String, verborgen: Boolean = false, wijzig: (String) -> Unit) =
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            T(hint, 11, kleur = Label)
            BasicTextField(
                value = waarde, onValueChange = wijzig, singleLine = true,
                textStyle = TextStyle(fontFamily = Mono, fontSize = 14.sp, color = Tekst), cursorBrush = SolidColor(Tekst),
                visualTransformation = if (verborgen) androidx.compose.ui.text.input.PasswordVisualTransformation() else androidx.compose.ui.text.input.VisualTransformation.None,
                modifier = Modifier.fillMaxWidth().border(1.dp, Lijn, RoundedCornerShape(8.dp)).padding(12.dp),
            )
        }
}
