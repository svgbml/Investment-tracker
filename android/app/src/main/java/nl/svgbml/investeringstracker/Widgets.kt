package nl.svgbml.investeringstracker

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.util.TypedValue
import android.view.View
import android.widget.RemoteViews
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** Het adres dat opent als je op een widget tikt. */
const val SITE = "https://svgbml.github.io/Investment-tracker/"

/** De kleuren van de mono-stijl. */
object Kleur {
    val ACHTER = Color.parseColor("#BD08090B")
    val TEKST = Color.WHITE
    val LABEL = Color.parseColor("#9EFFFFFF")
    val LABEL_TERMINAL = Color.parseColor("#94FFFFFF")
    val OP = Color.parseColor("#4CD995")
    val NEER = Color.parseColor("#FF7B66")
    val GEEN = Color.parseColor("#B4B2A9")
    val SCHEIDING = Color.parseColor("#24FFFFFF")
    val RAND = Color.parseColor("#3DFFFFFF")

    fun van(r: Richting) = when (r) {
        Richting.OP -> OP
        Richting.NEER -> NEER
        Richting.GEEN -> GEEN
    }
}

/** Waar de grafiek staat, als deel van de widget (links, boven, rechts, onder), en of hij doorloopt met verloop. */
data class Vlak(val l: Float, val t: Float, val r: Float, val b: Float, val doorlopend: Boolean = false)

enum class Soort(val layout: Int, val refW: Float, val refH: Float, val terminal: Boolean = false, val grafiek: Vlak? = null) {
    A(R.layout.w_a, 110f, 110f),
    B(R.layout.w_b, 110f, 110f, grafiek = Vlak(0f, .48f, 1f, 1f)),
    C(R.layout.w_c, 110f, 110f),
    D(R.layout.w_d, 240f, 110f, grafiek = Vlak(0f, .22f, 1f, 1f, true)),
    E(R.layout.w_e, 240f, 110f, terminal = true, grafiek = Vlak(0f, .30f, 1f, 1f, true)),
    F(R.layout.w_f, 240f, 110f),
    G(R.layout.w_g, 240f, 240f, grafiek = Vlak(0f, .56f, 1f, 1f)),
    H(R.layout.w_h, 240f, 240f),
    I(R.layout.w_i, 240f, 240f, terminal = true),
    J(R.layout.w_j, 500f, 110f, grafiek = Vlak(0f, .14f, 1f, 1f, true)),
    K(R.layout.w_k, 500f, 110f, grafiek = Vlak(0f, .30f, 1f, 1f, true)),
    L(R.layout.w_l, 500f, 110f, terminal = true),
    M(R.layout.w_m, 500f, 240f, grafiek = Vlak(0f, .56f, .58f, 1f)),
    N(R.layout.w_n, 500f, 240f, grafiek = Vlak(0f, .38f, 1f, 1f)),
    O(R.layout.w_o, 500f, 240f),
    P(R.layout.w_p, 240f, 110f),
    Q(R.layout.w_q, 500f, 240f),
    T(R.layout.w_t, 500f, 240f),
    V(R.layout.w_v, 500f, 110f),
    Y(R.layout.w_y, 500f, 110f),
    Z(R.layout.w_z, 240f, 110f),
    AA(R.layout.w_aa, 240f, 240f),
    AB(R.layout.w_ab, 110f, 110f),
    AE(R.layout.w_ae, 500f, 110f),
    AG(R.layout.w_ag, 240f, 240f),
    AJ(R.layout.w_aj, 500f, 240f);

    /** Hoek op referentiegrootte: 22 voor de hoge widgets, 19 voor de lage. */
    val hoek: Float get() = if (refH >= 240f) 22f else 19f

    val ontvanger: Class<out BasisWidget>
        get() = when (this) {
            A -> WidgetA::class.java; B -> WidgetB::class.java; C -> WidgetC::class.java; D -> WidgetD::class.java
            E -> WidgetE::class.java; F -> WidgetF::class.java; G -> WidgetG::class.java; H -> WidgetH::class.java
            I -> WidgetI::class.java; J -> WidgetJ::class.java; K -> WidgetK::class.java; L -> WidgetL::class.java
            M -> WidgetM::class.java; N -> WidgetN::class.java; O -> WidgetO::class.java; P -> WidgetP::class.java
            Q -> WidgetQ::class.java; T -> WidgetT::class.java; V -> WidgetV::class.java; Y -> WidgetY::class.java
            Z -> WidgetZ::class.java; AA -> WidgetAA::class.java; AB -> WidgetAB::class.java; AE -> WidgetAE::class.java
            AG -> WidgetAG::class.java; AJ -> WidgetAJ::class.java
        }
}

/**
 * Maten: alles op referentiegrootte maal f. Tekst nooit kleiner dan 11 sp; een terminal-variant die daaronder zou
 * komen, schaalt al zijn tekst mee op zodat de kleinste 11 sp is en de verhoudingen blijven.
 */
class Maat(val f: Float, private val dichtheid: Float, private val minTekst: Float, private val terminal: Boolean) {
    private val tf = if (terminal) max(f, minTekst / 11f) else f
    fun tekst(ref: Float): Float = if (terminal) ref * tf else max(ref * f, minTekst)
    fun px(ref: Float): Int = (ref * f * dichtheid).roundToInt()
}

object Widgets {
    /** Grootte in dp: in staande stand de minimale breedte en de maximale hoogte. Zonder opgave de referentie. */
    fun grootte(mgr: AppWidgetManager, id: Int, soort: Soort): Pair<Float, Float> {
        val o: Bundle? = mgr.getAppWidgetOptions(id)
        val w = o?.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH) ?: 0
        val h = o?.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT) ?: 0
        return if (w > 0 && h > 0) w.toFloat() to h.toFloat() else soort.refW * .7f to soort.refH * .7f
    }

    suspend fun allesBijwerken(ctx: Context) {
        val s = Opslag.lees(ctx)
        val mgr = AppWidgetManager.getInstance(ctx)
        Soort.entries.forEach { soort ->
            mgr.getAppWidgetIds(ComponentName(ctx, soort.ontvanger)).forEach { teken(ctx, mgr, it, soort, s) }
        }
    }

    fun teken(ctx: Context, mgr: AppWidgetManager, id: Int, soort: Soort, s: Stand) {
        val (w, h) = grootte(mgr, id, soort)
        mgr.updateAppWidget(id, bouw(ctx, soort, s, w, h))
    }

    fun bouw(ctx: Context, soort: Soort, s: Stand, wDp: Float, hDp: Float): RemoteViews {
        val res = ctx.resources
        val f = min(wDp / soort.refW, hDp / soort.refH)
        val m = Maat(f, res.displayMetrics.density, 11f * res.configuration.fontScale, soort.terminal)
        val k = s.kort
        if (!s.gekoppeld || k == null) return koppelScherm(ctx, soort, s, wDp, hDp, m)
        val rv = RemoteViews(ctx.packageName, soort.layout)
        rv.setInt(R.id.wortel, "setBackgroundResource", 0)
        rv.setImageViewBitmap(R.id.achter, achtergrond(ctx, soort, wDp, hDp, m, k))
        rv.setOnClickPendingIntent(R.id.wortel, siteIntent(ctx))
        Vuller(ctx, rv, m, k, s, soort.terminal, wDp).vul(soort)
        return rv
    }

    private fun koppelScherm(ctx: Context, soort: Soort, s: Stand, wDp: Float, hDp: Float, m: Maat): RemoteViews {
        val rv = RemoteViews(ctx.packageName, R.layout.w_koppel)
        rv.setInt(R.id.wortel, "setBackgroundResource", 0)
        rv.setImageViewBitmap(R.id.achter, achtergrond(ctx, soort, wDp, hDp, m, null))
        val tekst = when {
            s.ingetrokken -> "Opnieuw koppelen"
            s.worker == null -> "Koppel de app"
            else -> "Nog geen gegevens"
        }
        rv.setTextViewText(R.id.groot, tekst)
        rv.setTextViewTextSize(R.id.groot, TypedValue.COMPLEX_UNIT_DIP, m.tekst(13f))
        rv.setTextViewTextSize(R.id.lab1, TypedValue.COMPLEX_UNIT_DIP, m.tekst(11f))
        rv.setViewVisibility(R.id.lab1, if (soort.refW >= 240f || soort.refH >= 240f) View.VISIBLE else View.GONE)
        rv.setOnClickPendingIntent(R.id.wortel, koppelIntent(ctx))
        return rv
    }

    private fun siteIntent(ctx: Context): PendingIntent =
        PendingIntent.getActivity(ctx, 1, Intent(Intent.ACTION_VIEW, Uri.parse(SITE)), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

    private fun koppelIntent(ctx: Context): PendingIntent =
        PendingIntent.getActivity(ctx, 2, Intent(ctx, KoppelActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

    /** Systeemhoek op Android 12+ in dp, of null. */
    private fun systeemHoek(ctx: Context): Float? =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) ctx.resources.getDimension(android.R.dimen.system_app_widget_background_radius) / ctx.resources.displayMetrics.density else null

    /** Hoek van de widget in dp: de referentiehoek maal f, of de systeemhoek als die kleiner is. */
    fun hoek(ctx: Context, soort: Soort, f: Float): Float {
        val eigen = soort.hoek * f
        val sys = systeemHoek(ctx)
        return if (sys != null && sys > 0f) min(eigen, sys) else eigen
    }

    /**
     * De achtergrond als één bitmap: het afgeronde vlak, de rand (terminal), scheidingslijnen en de grafiek. De hoeken
     * snijden de grafiek af. Dichtheid hoogstens 2,5 om geheugen te sparen; de ImageView rekt hem op.
     */
    fun achtergrond(ctx: Context, soort: Soort, wDp: Float, hDp: Float, m: Maat, k: Kort?): Bitmap {
        val f = m.f
        val b = min(ctx.resources.displayMetrics.density, 2.5f)
        val w = max(1, (wDp * b).roundToInt())
        val h = max(1, (hDp * b).roundToInt())
        val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val c = Canvas(bmp)
        val r = hoek(ctx, soort, f) * b
        val vak = RectF(0f, 0f, w.toFloat(), h.toFloat())
        val vorm = Path().apply { addRoundRect(vak, r, r, Path.Direction.CW) }
        c.save()
        c.clipPath(vorm)
        c.drawColor(Kleur.ACHTER)
        val lijn = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Kleur.SCHEIDING; strokeWidth = b }
        val g = soort.grafiek
        if (k != null && g != null) {
            val vlak = RectF(w * g.l, h * g.t, w * g.r, h * g.b)
            val kleur = Kleur.van(Notatie.pct(k.vandaagPct).richting)
            if (soort.terminal) Grafiek.teken(c, vlak, k.reeks, kleur, 1.2f * f * b, .14f, g.doorlopend)
            else Grafiek.teken(c, vlak, k.reeks, kleur, 2.2f * f * b, .30f, g.doorlopend)
        }
        if (k != null && soort == Soort.K) {
            val l = 8f * f * b
            val kol = (w - 2 * l) / 4f
            for (i in 1..3) c.drawLine(l + i * kol, h * .25f, l + i * kol, h * .75f, lijn)
        }
        if (k != null && soort == Soort.M) {
            val x = w * .58f
            c.drawLine(x, 18f * f * b, x, h - 18f * f * b, lijn)
        }
        if (k != null) when (soort) {
            Soort.Q -> Tekenen.heat(ctx, c, w, h, b, m, k)
            Soort.T -> Tekenen.kalender(ctx, c, w, h, b, m, k, java.time.LocalDate.now(Notatie.AMSTERDAM))
            Soort.V -> Tekenen.staven(c, w, h, b, m, k)
            Soort.AG -> Tekenen.bijdrage(ctx, c, w, h, b, m, k)
            Soort.AJ -> Tekenen.raster(ctx, c, w, h, b, m, k)
            Soort.AA -> Tekenen.ring(ctx, c, w, h, b, m, Vuller.spreidingVan(k).second)
            else -> {}
        }
        c.restore()
        if (soort.terminal) {
            val sw = max(1f, b)
            val rand = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeWidth = sw; color = Kleur.RAND }
            val binnen = RectF(sw / 2, sw / 2, w - sw / 2, h - sw / 2)
            c.drawRoundRect(binnen, max(0f, r - sw / 2), max(0f, r - sw / 2), rand)
        }
        return bmp
    }
}

/** Vult de teksten, kleuren en maten van één widget. */
internal class Vuller(val ctx: Context, val rv: RemoteViews, val m: Maat, val k: Kort, val s: Stand, terminal: Boolean, val wDp: Float) {
    val lab = if (terminal) Kleur.LABEL_TERMINAL else Kleur.LABEL
    val vandaag = Notatie.pct(k.vandaagPct)
    val week = Notatie.pct(k.weekPct)
    val tijd = Notatie.tijd(k.gemeten)
    val bedrag = k.bedrag

    fun vul(soort: Soort) = when (soort) {
        Soort.A -> a(); Soort.B -> b(); Soort.C -> c(); Soort.D -> d(); Soort.E -> e()
        Soort.F -> f(); Soort.G -> g(); Soort.H -> h(); Soort.I -> i(); Soort.J -> j()
        Soort.K -> kk(); Soort.L -> l(); Soort.M -> mm(); Soort.N -> n(); Soort.O -> o()
        Soort.P -> p(); Soort.Q -> q(); Soort.T -> t(); Soort.V -> v()
        Soort.Y -> y(); Soort.Z -> z(); Soort.AA -> aa(); Soort.AB -> ab(); Soort.AE -> ae(); Soort.AG -> ag(); Soort.AJ -> aj()
    }

    // ---------- hulpjes ----------
    fun maat(id: Int, ref: Float) = rv.setTextViewTextSize(id, TypedValue.COMPLEX_UNIT_DIP, m.tekst(ref))
    fun pad(id: Int, l: Float, t: Float, r: Float, b: Float) = rv.setViewPadding(id, m.px(l), m.px(t), m.px(r), m.px(b))
    fun tekst(id: Int, t: CharSequence, kleur: Int = Kleur.TEKST, ref: Float? = null) {
        rv.setTextViewText(id, t)
        rv.setTextColor(id, kleur)
        if (ref != null) maat(id, ref)
    }
    fun pct(id: Int, p: Pct, ref: Float, na: String = "") = tekst(id, p.tekst + na, Kleur.van(p.richting), ref)
    fun toon(id: Int, ja: Boolean, weg: Int = View.GONE) = rv.setViewVisibility(id, if (ja) View.VISIBLE else weg)
    fun label(id: Int, t: CharSequence) = tekst(id, t, lab, 11f)

    /** Past de tekst in de breedte (dp)? JetBrains Mono is 0,6 em breed per teken. */
    fun past(t: String, ref: Float, ruimte: Float) = t.length * .6f * m.tekst(ref) <= ruimte

    /** Het volgende dividend kort: AAPL 12 feb., en als dat niet past AAPL 12/2. */
    fun divKort(ref: Float, ruimte: Float): String? = k.div?.let {
        val lang = it.tk + " " + Notatie.datumKort(it.dag)
        if (past(lang, ref, ruimte)) lang else it.tk + " " + it.dag.drop(8).trimStart('0') + "/" + it.dag.substring(5, 7).trimStart('0')
    }

    /** De tijd, met een grijs bolletje ervoor als de laatste poging mislukte (dat vervangt dan de punt ervoor). */
    fun tijdTekst(voor0: String = ""): CharSequence {
        if (s.fout == null) return voor0 + tijd
        val voor = if (voor0.endsWith(" · ")) voor0.dropLast(2) else voor0
        val sb = SpannableStringBuilder(voor).append("• ")
        sb.setSpan(ForegroundColorSpan(Kleur.GEEN), voor.length, voor.length + 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        return sb.append(tijd)
    }

    /** Bedrag als grote waarde, of zonder bedragen het percentage van vandaag in dezelfde grootte. */
    fun hoofd(groot: Float, klein: Float, kleinNa: Boolean = true) {
        if (bedrag != null) {
            tekst(R.id.groot, Notatie.bedrag(bedrag), Kleur.TEKST, groot)
            pct(R.id.pct, vandaag, klein, if (kleinNa) " vandaag" else "")
        } else {
            pct(R.id.groot, vandaag, groot)
            if (kleinNa) tekst(R.id.pct, "vandaag", lab, klein) else toon(R.id.pct, false)
        }
    }


    fun rijen(lijst: List<Beweger?>, tk: Float, pc: Float, tussen: Float) {
        val ids = listOf(
            Triple(R.id.r1, R.id.r1tk, R.id.r1pct), Triple(R.id.r2, R.id.r2tk, R.id.r2pct), Triple(R.id.r3, R.id.r3tk, R.id.r3pct),
            Triple(R.id.r4, R.id.r4tk, R.id.r4pct), Triple(R.id.r5, R.id.r5tk, R.id.r5pct), Triple(R.id.r6, R.id.r6tk, R.id.r6pct),
        )
        ids.forEachIndexed { n, (rij, t, p) ->
            val x = lijst.getOrNull(n)
            toon(rij, x != null)
            if (x != null) {
                tekst(t, x.tk, Kleur.TEKST, tk)
                pct(p, Notatie.pct(x.pct), pc)
                pad(rij, 0f, tussen, 0f, 0f)
            }
        }
    }

    /** Een kop met de S&P 500 erachter: 'Bewegers vandaag · S&P ▲ 0,42%', korter als dat niet past, en anders alleen de S&P. */
    fun kopSp(basis: String, ruimte: Float): CharSequence {
        val sp = k.sp ?: return basis
        val p = Notatie.pct(sp.pct)
        val voor = listOf("$basis · S&P ", "Bewegers · S&P ").firstOrNull { past(it + p.tekst, 11f, ruimte) } ?: "S&P "
        return SpannableStringBuilder(voor).append(p.tekst, ForegroundColorSpan(Kleur.van(p.richting)), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    }

    /** Breedte van de tijd rechts in een kop, met 8 dp tussenruimte. */
    fun tijdBreed() = (tijd.length + 2) * .6f * m.tekst(11f) + m.f * 8f

    /** Drie stijgers op plek 1-3 en drie dalers op plek 4-6; wat ontbreekt blijft leeg. */
    fun zes(): List<Beweger?> = List(3) { k.stijgers.getOrNull(it) } + List(3) { k.dalers.getOrNull(it) }

    fun tegelRes(r: Float, terminal: Boolean): Int {
        val n = r.roundToInt().coerceIn(4, 16)
        return ctx.resources.getIdentifier((if (terminal) "tegel_terminal_" else "tegel_") + n, "drawable", ctx.packageName)
    }

    /** Tegels in een rij van n met tussenruimte g: de helft van g aan elke binnenkant. */
    fun tegelRij(wraps: List<Int>, g: Float, boven: Float = 0f, onder: Float = 0f) {
        wraps.forEachIndexed { i, id -> pad(id, if (i > 0) g / 2 else 0f, boven, if (i < wraps.size - 1) g / 2 else 0f, onder) }
    }

    // ---------- 1x1 ----------
    fun a() {
        pct(R.id.groot, vandaag, 23f)
        label(R.id.lab1, "vandaag")
        pad(R.id.lab1, 0f, 2f, 0f, 0f)
    }

    fun b() {
        pct(R.id.groot, vandaag, 15f)
        pad(R.id.inhoud, 13f, 12f, 13f, 0f)
    }

    fun c() {
        pad(R.id.inhoud, 12f, 12f, 12f, 12f)
        label(R.id.lab1, "Dividend")
        val d = k.div
        val dagen = d?.let { Notatie.dagenTot(it.dag) ?: it.dagen }
        if (d == null || dagen == null || dagen < 0) {
            toon(R.id.groot, false)
            tekst(R.id.klein, "geen", Kleur.TEKST, 15f)
            toon(R.id.lab2, false, View.INVISIBLE)
            return
        }
        val ruimte = wDp - m.f * 24f
        val (getal, woord0) = Notatie.aftellen(dagen)
        // Te smal voor 'dagen' naast een groot getal: dan 'd'
        val woord = if (getal.isEmpty() || getal.length * .6f * m.tekst(32f) + woord0.length * .6f * m.tekst(15f) <= ruimte) woord0 else " d"
        toon(R.id.groot, getal.isNotEmpty())
        tekst(R.id.groot, getal, Kleur.TEKST, 32f)
        tekst(R.id.klein, woord, Kleur.TEKST, 15f)
        val lang = d.tk + " · " + Notatie.datumKort(d.dag)
        label(R.id.lab2, if (past(lang, 11f, ruimte)) lang else d.tk)
    }

    // ---------- 2x1 ----------
    fun d() {
        pad(R.id.inhoud, 16f, 14f, 16f, 0f)
        label(R.id.lab1, "Portefeuille · 1W")
        hoofd(25f, 13f)
        pad(R.id.groot, 0f, 2f, 0f, 0f); pad(R.id.pct, 0f, 2f, 0f, 0f)
    }

    fun e() {
        pad(R.id.inhoud, 16f, 14f, 16f, 14f)
        label(R.id.lab1, "Grootste beweger")
        val top = k.lijst.firstOrNull()
        tekst(R.id.tk, top?.tk ?: "–", Kleur.TEKST, 19f)
        pct(R.id.pct, Notatie.pct(top?.pct), 12f)
        pad(R.id.pct, 10f, 0f, 0f, 0f)
        val beste = k.lijst.filter { it.pct > 0 }.maxByOrNull { it.pct }
        toon(R.id.beste, beste != null, View.INVISIBLE)
        if (beste != null) {
            val p = Notatie.pct(beste.pct)
            val sb = SpannableStringBuilder()
            sb.append("Beste: ", ForegroundColorSpan(lab), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            sb.append(beste.tk + " ", ForegroundColorSpan(Kleur.TEKST), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            sb.append(p.tekst, ForegroundColorSpan(Kleur.van(p.richting)), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            tekst(R.id.beste, sb, Kleur.TEKST, 11f)
        }
    }

    fun f() {
        pad(R.id.inhoud, 16f, 14f, 16f, 14f)
        pad(R.id.icoonvak, 16f, 14f, 16f, 14f)
        label(R.id.lab1, "Volgend dividend")
        val d = k.div
        if (d == null) {
            toon(R.id.groot, false, View.INVISIBLE)
            tekst(R.id.klein, "Geen dividend aangekondigd", Kleur.TEKST, 13f)
            return
        }
        tekst(R.id.groot, d.tk, Kleur.TEKST, 25f)
        tekst(R.id.klein, Notatie.datumKort(d.dag) + (d.eur?.let { " · " + Notatie.bedragCenten(it) } ?: ""), Kleur.TEKST, 13f)
    }

    // ---------- 2x2 ----------
    fun g() {
        pad(R.id.inhoud, 18f, 18f, 18f, 0f)
        label(R.id.lab1, "Portefeuille · 1W")
        label(R.id.tijd, tijdTekst())
        hoofd(34f, 15f)
        pad(R.id.groot, 0f, 4f, 0f, 0f); pad(R.id.pct, 0f, 4f, 0f, 0f)
    }

    fun h() {
        pad(R.id.inhoud, 18f, 18f, 18f, 18f)
        label(R.id.lab1, kopSp("Bewegers vandaag", wDp - m.f * 36f - tijdBreed()))
        label(R.id.tijd, tijdTekst())
        pad(R.id.kop, 0f, 0f, 0f, 3f) // samen met de 5 boven de eerste regel: 8
        rijen(zes(), 16f, 15f, 5f)
        toon(R.id.sch, k.stijgers.isNotEmpty() && k.dalers.isNotEmpty())
        pad(R.id.sch, 0f, 5f, 0f, 0f)
    }

    fun i() {
        pad(R.id.inhoud, 18f, 18f, 18f, 18f)
        val r = m.f * 11f
        if (bedrag != null) {
            label(R.id.lab1, "Portefeuille")
            tekst(R.id.groot, Notatie.bedrag(bedrag), Kleur.TEKST, 27f)
            label(R.id.t1lab, "Vandaag"); pct(R.id.t1w, vandaag, 13f)
        } else {
            label(R.id.lab1, "Vandaag")
            pct(R.id.groot, vandaag, 27f)
            label(R.id.t1lab, "Gemeten"); tekst(R.id.t1w, tijdTekst(), Kleur.TEKST, 13f)
        }
        label(R.id.t2lab, "Week"); pct(R.id.t2w, week, 13f)
        tegelRij(listOf(R.id.t1wrap, R.id.t2wrap), 8f)
        listOf(R.id.t1, R.id.t2).forEach { rv.setInt(it, "setBackgroundResource", tegelRes(r, true)); pad(it, 12f, 10f, 12f, 10f) }
    }

    // ---------- 4x1 ----------
    fun j() {
        pad(R.id.inhoud, 16f, 14f, 16f, 0f)
        label(R.id.lab1, tijdTekst("Portefeuille · 1W · "))
        hoofd(28f, 14f)
        pad(R.id.groot, 0f, 2f, 0f, 0f); pad(R.id.pct, 0f, 2f, 0f, 0f)
    }

    fun kk() {
        pad(R.id.inhoud, 8f, 0f, 8f, 0f)
        val kolom = (wDp - m.f * 16f) / 4f - m.f * 24f
        listOf(R.id.t1, R.id.t2, R.id.t3, R.id.t4).forEach { pad(it, 12f, 0f, 12f, 0f) }
        if (bedrag != null) {
            label(R.id.t1lab, "Waarde"); tekst(R.id.t1w, Notatie.bedrag(bedrag), Kleur.TEKST, 21f)
            label(R.id.t2lab, "Vandaag"); pct(R.id.t2w, vandaag, 19f)
            label(R.id.t3lab, "Week"); pct(R.id.t3w, week, 19f)
            label(R.id.t4lab, "Dividend"); tekst(R.id.t4w, divKort(15f, kolom) ?: "geen", Kleur.TEKST, 15f)
        } else {
            label(R.id.t1lab, "Vandaag"); pct(R.id.t1w, vandaag, 21f)
            label(R.id.t2lab, "Week"); pct(R.id.t2w, week, 19f)
            label(R.id.t3lab, "Dividend"); tekst(R.id.t3w, divKort(15f, kolom) ?: "geen", Kleur.TEKST, 15f)
            label(R.id.t4lab, "Gemeten"); tekst(R.id.t4w, tijdTekst(), Kleur.TEKST, 15f)
        }
    }

    fun l() {
        pad(R.id.inhoud, 16f, 12f, 16f, 12f)
        label(R.id.lab1, kopSp("Bewegers vandaag", wDp - m.f * 32f - tijdBreed()))
        label(R.id.tijd, tijdTekst())
        pad(R.id.kop, 0f, 0f, 0f, 5f) // 8 met de halve tussenruimte van de eerste rij
        val zes = zes()
        val r = m.f * 8f
        val wraps = listOf(R.id.r1wrap, R.id.r2wrap, R.id.r3wrap, R.id.r4wrap, R.id.r5wrap, R.id.r6wrap)
        val rijen = listOf(R.id.r1, R.id.r2, R.id.r3, R.id.r4, R.id.r5, R.id.r6)
        val tks = listOf(R.id.r1tk, R.id.r2tk, R.id.r3tk, R.id.r4tk, R.id.r5tk, R.id.r6tk)
        val pcs = listOf(R.id.r1pct, R.id.r2pct, R.id.r3pct, R.id.r4pct, R.id.r5pct, R.id.r6pct)
        tegelRij(wraps.take(3), 6f, 3f, 3f)
        tegelRij(wraps.drop(3), 6f, 3f, 3f)
        zes.forEachIndexed { n, x ->
            toon(rijen[n], x != null, View.INVISIBLE)
            rv.setInt(rijen[n], "setBackgroundResource", tegelRes(r, true))
            pad(rijen[n], 10f, 0f, 10f, 0f) // verticaal gecentreerd; 5 boven en onder past niet bij 11 sp op een lage widget
            if (x != null) {
                tekst(tks[n], x.tk, Kleur.TEKST, 11f)
                pct(pcs[n], Notatie.pct(x.pct), 11f)
            }
        }
    }

    // ---------- 4x2 ----------
    fun mm() {
        pad(R.id.links, 18f, 18f, 18f, 0f)
        label(R.id.lab1, tijdTekst("Portefeuille · 1W · "))
        hoofd(34f, 15f)
        pad(R.id.groot, 0f, 4f, 0f, 0f); pad(R.id.pct, 0f, 4f, 0f, 0f)
        pad(R.id.rechts, 16f, 18f, 18f, 18f)
        label(R.id.lab2, kopSp("Bewegers", wDp * .42f - m.f * 34f))
        rijen(zes().filterNotNull(), 15f, 14f, 5f)
        pad(R.id.r1, 0f, 4f, 0f, 0f)
    }

    fun n() {
        pad(R.id.inhoud, 20f, 18f, 20f, 0f)
        hoofd(34f, 16f, kleinNa = false)
        pad(R.id.pct, 10f, 0f, 0f, 0f)
        label(R.id.lab1, tijdTekst("1W · "))
    }

    fun o() {
        pad(R.id.inhoud, 14f, 14f, 14f, 14f)
        val r = m.f * 11f
        val tegels = listOf(R.id.t1, R.id.t2, R.id.t3, R.id.t4, R.id.t5, R.id.t6)
        tegels.forEach { rv.setInt(it, "setBackgroundResource", tegelRes(r, false)); pad(it, 12f, 10f, 12f, 10f) }
        tegelRij(listOf(R.id.t1wrap, R.id.t2wrap, R.id.t3wrap), 8f, 0f, 4f)
        tegelRij(listOf(R.id.t4wrap, R.id.t5wrap, R.id.t6wrap), 8f, 4f, 0f)
        if (bedrag != null) {
            label(R.id.t1lab, "Waarde"); tekst(R.id.t1w, Notatie.bedrag(bedrag), Kleur.TEKST, 21f)
            label(R.id.t2lab, "Vandaag"); pct(R.id.t2w, vandaag, 19f)
            label(R.id.t3lab, "Week"); pct(R.id.t3w, week, 19f)
        } else {
            label(R.id.t1lab, "Vandaag"); pct(R.id.t1w, vandaag, 21f)
            label(R.id.t2lab, "Week"); pct(R.id.t2w, week, 19f)
            label(R.id.t3lab, "Gemeten"); tekst(R.id.t3w, tijdTekst(), Kleur.TEKST, 19f)
        }
        label(R.id.t4lab, "Dividend"); tekst(R.id.t4w, divKort(16f, (wDp - m.f * 44f) / 3f - m.f * 24f) ?: "geen", Kleur.TEKST, 16f)
        val beste = k.stijgers.firstOrNull()
        val slechtste = k.dalers.firstOrNull()
        label(R.id.t5lab, "Beste"); tekst(R.id.t5w, beste?.tk ?: "–", Kleur.TEKST, 16f)
        if (beste != null) pct(R.id.t5p, Notatie.pct(beste.pct), 14f)
        toon(R.id.t5p, beste != null)
        label(R.id.t6lab, "Slechtste"); tekst(R.id.t6w, slechtste?.tk ?: "–", Kleur.TEKST, 16f)
        if (slechtste != null) pct(R.id.t6p, Notatie.pct(slechtste.pct), 14f)
        toon(R.id.t6p, slechtste != null)
        pad(R.id.t5p, 6f, 0f, 0f, 0f); pad(R.id.t6p, 6f, 0f, 0f, 0f)
    }

    // ---------- nieuw ----------
    /** Een stuk tekst in een kleur, voor kop- en voetregels met kleur. */
    private fun SpannableStringBuilder.kleur(t: String, kl: Int): SpannableStringBuilder = append(t, ForegroundColorSpan(kl), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)

    fun p() {
        pad(R.id.inhoud, 16f, 12f, 16f, 12f)
        label(R.id.lab1, "Jij tegen de markt")
        val v = k.markt
        label(R.id.tijd, if (v == null || v.vandaag) tijdTekst() else Notatie.datumKort(v.dag))
        pad(R.id.tijd, 8f, 0f, 0f, 0f)
        toon(R.id.lab2, false)
        tekst(R.id.r1tk, "Jij", lab, 13f)
        pct(R.id.r1pct, Notatie.pct(v?.jij ?: k.vandaagPct), 22f)
        // Tweede regel: de S&P links, het verschil in procentpunten rechts
        val sp = Notatie.pct(v?.sp ?: k.sp?.pct)
        tekst(R.id.r2tk, SpannableStringBuilder().kleur("S&P ", lab).kleur(sp.tekst, Kleur.van(sp.richting)), Kleur.TEKST, 13f)
        pad(R.id.r2, 0f, 4f, 0f, 0f)
        if (v == null) { tekst(R.id.r2pct, "", lab, 13f); return }
        val pt = v.punten
        if (kotlin.math.abs(pt) < .005) { tekst(R.id.r2pct, "gelijk", lab, 13f); return }
        val getal = (if (pt > 0) "+" else "−") + String.format(java.util.Locale.forLanguageTag("nl-NL"), "%.2f", kotlin.math.abs(pt)) + " pt"
        val links = ("S&P " + sp.tekst).length
        val woord = if (pt > 0) " beter" else " slechter"
        val na = if (past(" ".repeat(links + 2) + getal + woord, 13f, wDp - m.f * 32f)) woord else ""
        tekst(R.id.r2pct, SpannableStringBuilder().kleur(getal, if (pt > 0) Kleur.OP else Kleur.NEER).kleur(na, lab), Kleur.TEKST, 13f)
    }

    fun q() {
        pad(R.id.inhoud, 16f, 14f, 16f, 16f)
        val ps = k.heat
        label(R.id.lab1, if (ps.isEmpty()) "Nog geen posities" else "Vandaag per positie")
        label(R.id.tijd, tijdTekst())
        rv.setContentDescription(R.id.wortel, "Vandaag per positie: " + ps.joinToString(", ") { it.tk + " " + Notatie.pct(it.pct).tekst })
    }

    fun t() {
        pad(R.id.links, 18f, 18f, 8f, 18f)
        val mnd = k.maand
        val ym = Vlakken.maandVan(mnd?.maand)
        val naam = if (ym == null) "Deze maand" else MAANDEN[ym.second - 1]
        label(R.id.lab1, naam)
        val lijst = mnd?.lijst ?: emptyList()
        val n = lijst.size
        val woord = if (n == 1) "uitkering" else "uitkeringen"
        val totaal = mnd?.totaal
        tekst(R.id.groot, totaal?.let { Notatie.bedragCenten(it) } ?: if (n == 0) "geen" else n.toString(), Kleur.TEKST, 26f)
        val ruimte = wDp * .36f - m.f * 26f
        label(R.id.lab2, if (totaal != null) listOf("verwacht · $n $woord", "$n $woord").first { past(it, 11f, ruimte) || it == "$n $woord" }
            else listOf("$woord deze maand", woord).first { past(it, 11f, ruimte) || it == woord })
        pad(R.id.groot, 0f, 4f, 0f, 2f)
        val vandaag = java.time.LocalDate.now(Notatie.AMSTERDAM).toString()
        val kies = lijst.filter { it.dag >= vandaag }.take(3).ifEmpty { lijst.takeLast(3) }
        listOf(Triple(R.id.r1, R.id.r1tk, R.id.r1pct), Triple(R.id.r2, R.id.r2tk, R.id.r2pct), Triple(R.id.r3, R.id.r3tk, R.id.r3pct)).forEachIndexed { i, (rij, tk, dg) ->
            val u = kies.getOrNull(i)
            toon(rij, u != null)
            if (u != null) {
                tekst(tk, u.tk, Kleur.TEKST, 12f); tekst(dg, Notatie.datumKort(u.dag), lab, 12f)
                pad(rij, 0f, if (i > 0) 4f else 0f, 0f, 0f)
            }
        }
        rv.setContentDescription(R.id.wortel, "$naam: " + if (n == 0) "geen uitkeringen" else lijst.joinToString(", ") { it.tk + " " + Notatie.datumKort(it.dag) })
    }

    fun v() {
        pad(R.id.inhoud, 16f, 12f, 16f, 0f)
        val r = k.dagReeks.takeLast(20)
        label(R.id.lab1, if (r.isEmpty()) "Nog geen handelsdagen" else if (r.size == 1) "Vandaag" else "Laatste ${r.size} handelsdagen")
        val op = r.count { it.second > 0 }
        val neer = r.count { it.second < 0 }
        val sb = SpannableStringBuilder()
        if (r.isNotEmpty()) sb.kleur("$op ▲", Kleur.OP).kleur(" · ", lab).kleur("$neer ▼", Kleur.NEER).kleur(" · ", lab)
        label(R.id.tijd, sb.append(tijdTekst()))
        rv.setContentDescription(R.id.wortel, "Laatste ${r.size} handelsdagen: $op omhoog, $neer omlaag")
    }

    fun y() {
        pad(R.id.inhoud, 16f, 10f, 16f, 10f)
        pad(R.id.kop, 0f, 0f, 0f, 6f)
        label(R.id.lab1, "Deze week")
        val nu = try { java.time.LocalDate.parse(k.gemeten!!.take(10)) } catch (e: Exception) { java.time.LocalDate.now(Notatie.AMSTERDAM) }
        val maandag = nu.minusDays((nu.dayOfWeek.value - 1).toLong())
        val per = k.dagReeks.toMap()
        val dagen = (0 until 5).map { maandag.plusDays(it.toLong()) }
        val week = dagen.mapNotNull { per[it.toString()] }
        val wk = if (week.isEmpty()) null else week.fold(1.0) { a, x -> a * (1 + x) } - 1
        val sb = SpannableStringBuilder()
        if (wk != null) { val p = Notatie.pct(wk); sb.kleur("week ", lab).kleur(p.tekst, Kleur.van(p.richting)).kleur(" · ", lab) }
        label(R.id.tijd, sb.append(tijdTekst()))
        val ids = listOf(R.id.t1, R.id.t2, R.id.t3, R.id.t4, R.id.t5)
        tegelRij(listOf(R.id.t1wrap, R.id.t2wrap, R.id.t3wrap, R.id.t4wrap, R.id.t5wrap), 6f)
        val namen = listOf("ma", "di", "wo", "do", "vr")
        dagen.forEachIndexed { i, d ->
            val v = per[d.toString()]
            val vandaag = d == nu
            rv.setInt(ids[i], "setBackgroundResource", if (vandaag) R.drawable.tegel_vandaag else tegelRes(m.f * 8f, false))
            pad(ids[i], 10f, 4f, 8f, 4f)
            label(listOf(R.id.t1lab, R.id.t2lab, R.id.t3lab, R.id.t4lab, R.id.t5lab)[i], namen[i] + if (vandaag && wDp > m.f * 400f) " · nu" else "")
            val wid = listOf(R.id.t1w, R.id.t2w, R.id.t3w, R.id.t4w, R.id.t5w)[i]
            if (v == null) tekst(wid, "–", lab, 14f) else pct(wid, Notatie.pct(v), 14f)
        }
        rv.setContentDescription(R.id.wortel, "Deze week: " + dagen.mapIndexed { i, d -> namen[i] + " " + Notatie.pct(per[d.toString()]).tekst }.joinToString(", "))
    }

    fun z() {
        pad(R.id.inhoud, 16f, 14f, 16f, 14f)
        val j = k.jaar
        label(R.id.lab1, if (j == null) "Jaar tot nu" else "${j.jaar} tot nu")
        label(R.id.tijd, tijdTekst())
        pct(R.id.groot, Notatie.pct(j?.pct), 24f)
        val sp = j?.sp
        if (j == null || sp == null) { label(R.id.lab2, "zonder stortingen"); return }
        val ps = Notatie.pct(sp.pct)
        val pt = (j.pct - sp.pct) * 100
        val sb = SpannableStringBuilder().kleur("S&P ", lab).kleur(ps.tekst, Kleur.van(ps.richting))
        val getal = (if (pt >= 0) "+" else "−") + String.format(java.util.Locale.forLanguageTag("nl-NL"), "%.2f", kotlin.math.abs(pt)) + " pt"
        if (past("S&P ${ps.tekst} · $getal", 11f, wDp - m.f * 32f)) sb.kleur(" · ", lab).kleur(getal, if (pt >= 0) Kleur.OP else Kleur.NEER)
        label(R.id.lab2, sb)
    }

    fun aa() {
        pad(R.id.inhoud, 18f, 18f, 18f, 18f)
        val (land, delen) = spreidingVan(k)
        label(R.id.lab1, if (land) "Spreiding · land" else "Spreiding · sector")
        if (!past((if (land) "Spreiding · land" else "Spreiding · sector") + "  10 posities", 11f, wDp - m.f * 36f)) label(R.id.lab1, if (land) "Land" else "Sector")
        label(R.id.tijd, if (k.heat.isEmpty()) tijdTekst() else "${k.heat.size} posities")
        val tinten = listOf(1f, .78f, .62f, .5f)
        listOf(Triple(R.id.r1, R.id.r1tk, R.id.r1pct), Triple(R.id.r2, R.id.r2tk, R.id.r2pct), Triple(R.id.r3, R.id.r3tk, R.id.r3pct), Triple(R.id.r4, R.id.r4tk, R.id.r4pct))
            .forEachIndexed { i, (rij, t, p) ->
                val d = delen.getOrNull(i)
                toon(rij, d != null)
                if (d != null) {
                    val kl = Color.argb((tinten[i] * 255).toInt(), 255, 255, 255)
                    tekst(t, naamKort(d.first, land), kl, 12f); tekst(p, Math.round(d.second * 100).toString() + "%", kl, 12f)
                    pad(rij, 0f, if (i > 0) 6f else 0f, 0f, 0f)
                }
            }
        pad(R.id.delen, 12f, 0f, 0f, 0f)
        val eerste = delen.firstOrNull()
        val voet = if (eerste == null) "Nog geen profielen" else listOf((if (land) "Grootste land: " else "Grootste sector: ") + naamLang(eerste.first, land), "Grootste: " + naamLang(eerste.first, land), "Grootste: " + naamKort(eerste.first, land))
            .firstOrNull { past(it, 11f, wDp - m.f * 36f) }
        toon(R.id.lab2, voet != null)
        if (voet != null) label(R.id.lab2, voet)
        rv.setContentDescription(R.id.wortel, (if (land) "Spreiding per land: " else "Spreiding per sector: ") + delen.joinToString(", ") { naamLang(it.first, land) + " " + Math.round(it.second * 100) + " procent" })
    }

    fun ab() {
        pad(R.id.inhoud, 12f, 12f, 12f, 12f)
        val t = k.top
        if (t == null) { label(R.id.lab1, "Je top"); tekst(R.id.groot, "–", lab, 20f); label(R.id.lab2, "nog geen dagen"); return }
        val opTop = t.pct > -0.00005
        val ruimte = wDp - m.f * 24f
        label(R.id.lab1, if (opTop) "Op je top" else if (past("Onder je top", 11f, ruimte)) "Onder je top" else "Onder top")
        if (opTop) tekst(R.id.groot, "top", Kleur.OP, 20f) else pct(R.id.groot, Notatie.pct(t.pct), 20f)
        val dag = Notatie.datumKort(t.dag)
        label(R.id.lab2, ((if (opTop) "sinds " else "top ") + dag).takeIf { past(it, 11f, ruimte) } ?: dag)
    }

    fun ae() {
        pad(R.id.inhoud, 16f, 12f, 16f, 12f)
        label(R.id.lab1, "Nieuws over je posities")
        val n = k.nieuws
        if (n == null) { label(R.id.tijd, tijdTekst()); tekst(R.id.groot, "Geen nieuws deze week", lab, 13f); toon(R.id.lab2, false); return }
        val vandaag = java.time.LocalDate.now(Notatie.AMSTERDAM).toString()
        label(R.id.tijd, if (n.t != null && n.t.take(10) == vandaag) Notatie.tijd(n.t) else n.t?.let { Notatie.datumKort(it) } ?: "")
        tekst(R.id.groot, n.kop, Kleur.TEKST, 13f)
        label(R.id.lab2, SpannableStringBuilder().kleur(n.tk, Kleur.TEKST).kleur(n.bron?.let { " · $it" } ?: "", lab))
        rv.setContentDescription(R.id.wortel, "Nieuws over " + n.tk + ": " + n.kop)
    }

    fun ag() {
        pad(R.id.inhoud, 18f, 18f, 18f, 18f)
        val l = k.bijdrage
        label(R.id.lab1, if (l.isEmpty()) "Nog geen bijdrage" else "Bijdrage vandaag")
        label(R.id.tijd, tijdTekst())
        val v = Notatie.pct(k.vandaagPct)
        val meest = l.firstOrNull()?.first
        val ruimte = wDp - m.f * 36f
        val sb = SpannableStringBuilder().kleur("Samen ", lab).kleur(v.tekst, Kleur.van(v.richting))
        if (meest != null && past("Samen ${v.tekst} · meest: $meest", 11f, ruimte)) sb.kleur(" · meest: ", lab).kleur(meest, Kleur.TEKST)
        label(R.id.lab2, sb)
        rv.setContentDescription(R.id.wortel, "Bijdrage vandaag: " + l.joinToString(", ") { it.first + " " + Tekenen.punten(it.second) })
    }

    fun aj() {
        pad(R.id.inhoud, 18f, 16f, 18f, 16f)
        val r = k.dagReeks
        label(R.id.lab1, if (r.isEmpty()) "Nog geen handelsdagen" else "Laatste 13 weken")
        val op = r.count { it.second > 0 }
        val neer = r.count { it.second < 0 }
        val sb = SpannableStringBuilder()
        if (r.isNotEmpty()) sb.kleur("$op ▲", Kleur.OP).kleur(" · ", lab).kleur("$neer ▼", Kleur.NEER).kleur(" · ", lab)
        label(R.id.tijd, sb.append(tijdTekst()))
        rv.setContentDescription(R.id.wortel, "Laatste ${r.size} handelsdagen: $op omhoog, $neer omlaag")
    }

    companion object {
        /** Sector, of land als de sectoren grotendeels onbekend zijn en de landen niet. */
        fun spreidingVan(k: Kort): Pair<Boolean, List<Pair<String, Double>>> {
            val s = k.delen(false)
            val l = k.delen(true)
            val onbekend = { x: List<Pair<String, Double>> -> x.filter { it.first == "Onbekend" }.sumOf { it.second } }
            return if (s.isNotEmpty() && onbekend(s) > .5 && onbekend(l) < onbekend(s)) true to l else false to s
        }

        private val KORT = mapOf("Technology" to "Tech", "Healthcare" to "Zorg", "Financial Services" to "Financieel", "Consumer Cyclical" to "Consument",
            "Consumer Defensive" to "Basisgoed", "Industrials" to "Industrie", "Energy" to "Energie", "Utilities" to "Nuts", "Real Estate" to "Vastgoed",
            "Basic Materials" to "Grondstof", "Communication Services" to "Media")
        private val SECTOREN = mapOf("Technology" to "Technologie", "Healthcare" to "Zorg", "Financial Services" to "Financiën", "Consumer Cyclical" to "Consument",
            "Consumer Defensive" to "Basisgoed", "Industrials" to "Industrie", "Energy" to "Energie", "Utilities" to "Nutsbedrijf", "Real Estate" to "Vastgoed",
            "Basic Materials" to "Grondstoffen", "Communication Services" to "Communicatie")
        private val LANDEN = mapOf("US" to "VS", "NL" to "Nederland", "GB" to "VK", "DE" to "Duitsland", "FR" to "Frankrijk", "CN" to "China", "TW" to "Taiwan",
            "JP" to "Japan", "IE" to "Ierland", "CA" to "Canada", "CH" to "Zwitserland", "DK" to "Denemarken", "BE" to "België", "ES" to "Spanje", "IT" to "Italië", "KR" to "Zuid-Korea")

        /** De naam voluit (voor de voetregel en schermlezers) en kort (voor de rijen naast de ring). */
        fun naamLang(n: String, land: Boolean): String = (if (land) LANDEN[n.uppercase()] else SECTOREN[n]) ?: n
        fun naamKort(n: String, land: Boolean): String = (if (land) LANDEN[n.uppercase()] else KORT[n]) ?: n

        val MAANDEN = listOf("Januari", "Februari", "Maart", "April", "Mei", "Juni", "Juli", "Augustus", "September", "Oktober", "November", "December")
    }
}

/** Gemeenschappelijk deel van de 15 widgets: elke soort heeft een eigen ontvanger met een eigen naam en voorbeeld. */
abstract class BasisWidget(private val soort: Soort) : AppWidgetProvider() {
    override fun onUpdate(ctx: Context, mgr: AppWidgetManager, ids: IntArray) = bijwerken(ctx, ids)

    override fun onAppWidgetOptionsChanged(ctx: Context, mgr: AppWidgetManager, id: Int, opties: Bundle) = bijwerken(ctx, intArrayOf(id))

    override fun onEnabled(ctx: Context) = Verversen.plan(ctx)

    private fun bijwerken(ctx: Context, ids: IntArray) {
        val klaar = goAsync()
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val s = Opslag.lees(ctx)
                val mgr = AppWidgetManager.getInstance(ctx)
                ids.forEach { Widgets.teken(ctx, mgr, it, soort, s) }
                // De update van het systeem (elk half uur, ook uit de slaapstand): ophalen als de stand ouder is dan 10 minuten
                if (s.gekoppeld && System.currentTimeMillis() - s.bijgewerkt > Verversen.ELKE_MINUTEN * 60_000) Verversen.nu(ctx)
                if (s.gekoppeld) Verversen.plan(ctx)
            } finally {
                klaar.finish()
            }
        }
    }
}

class WidgetA : BasisWidget(Soort.A)
class WidgetB : BasisWidget(Soort.B)
class WidgetC : BasisWidget(Soort.C)
class WidgetD : BasisWidget(Soort.D)
class WidgetE : BasisWidget(Soort.E)
class WidgetF : BasisWidget(Soort.F)
class WidgetG : BasisWidget(Soort.G)
class WidgetH : BasisWidget(Soort.H)
class WidgetI : BasisWidget(Soort.I)
class WidgetJ : BasisWidget(Soort.J)
class WidgetK : BasisWidget(Soort.K)
class WidgetL : BasisWidget(Soort.L)
class WidgetM : BasisWidget(Soort.M)
class WidgetN : BasisWidget(Soort.N)
class WidgetO : BasisWidget(Soort.O)
class WidgetP : BasisWidget(Soort.P)
class WidgetQ : BasisWidget(Soort.Q)
class WidgetT : BasisWidget(Soort.T)
class WidgetV : BasisWidget(Soort.V)
class WidgetY : BasisWidget(Soort.Y)
class WidgetZ : BasisWidget(Soort.Z)
class WidgetAA : BasisWidget(Soort.AA)
class WidgetAB : BasisWidget(Soort.AB)
class WidgetAE : BasisWidget(Soort.AE)
class WidgetAG : BasisWidget(Soort.AG)
class WidgetAJ : BasisWidget(Soort.AJ)
