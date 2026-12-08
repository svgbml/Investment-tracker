package nl.svgbml.investeringstracker

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import java.time.LocalDate
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/** Een rechthoek zonder Android-klassen, zodat het rekenwerk ook in een gewone unittest draait. */
data class Vak(val l: Float, val t: Float, val r: Float, val b: Float) {
    val w: Float get() = r - l
    val h: Float get() = b - t
}

/** Rekenwerk voor de widgets die hun inhoud tekenen: heatmap, kalender en staven. */
object Vlakken {
    /**
     * Treemap: verdeel de gewichten (grootste eerst) in twee delen van zo gelijk mogelijk gewicht, splits het vak langs
     * de lange kant naar verhouding en herhaal. De volgorde blijft, de vlakken vullen het vak precies.
     */
    fun boom(g: List<Double>, v: Vak): List<Vak> {
        if (g.isEmpty()) return emptyList()
        if (g.size == 1) return listOf(v)
        val tot = g.sum()
        if (tot <= 0) return boom(List(g.size) { 1.0 }, v)
        var acc = 0.0
        var best = 1
        var bestD = Double.MAX_VALUE
        for (n in 1 until g.size) {
            acc += g[n - 1]
            val d = abs(acc - tot / 2)
            if (d < bestD) { bestD = d; best = n }
        }
        val a = g.subList(0, best)
        val z = g.subList(best, g.size)
        val fa = (a.sum() / tot).toFloat()
        return if (v.w >= v.h) {
            val x = v.l + v.w * fa
            boom(a, Vak(v.l, v.t, x, v.b)) + boom(z, Vak(x, v.t, v.r, v.b))
        } else {
            val y = v.t + v.h * fa
            boom(a, Vak(v.l, v.t, v.r, y)) + boom(z, Vak(v.l, y, v.r, v.b))
        }
    }

    /** De maand als kalender met maandag eerst: de kolom van de 1e (0 = maandag) en het aantal dagen. */
    fun kalender(jaar: Int, maand: Int): Pair<Int, Int> = LocalDate.of(jaar, maand, 1).let { (it.dayOfWeek.value - 1) to it.lengthOfMonth() }

    /** Aantal weekrijen van een maand. */
    fun weken(eerste: Int, dagen: Int): Int = (eerste + dagen + 6) / 7

    /** JJJJ-MM naar jaar en maand, of null. */
    fun maandVan(t: String?): Pair<Int, Int>? = try {
        val d = LocalDate.parse(t!!.take(7) + "-01")
        d.year to d.monthValue
    } catch (e: Exception) {
        null
    }
}

/** Tekent de inhoud van de heatmap (Q), de dividendmaand (T) en de dagresultaten (V) in de achtergrond. */
object Tekenen {
    private var fonts: Triple<Typeface, Typeface, Typeface>? = null

    /** Regular, Medium en SemiBold van JetBrains Mono, of de gewone monospace als dat niet lukt. */
    private fun letters(ctx: Context): Triple<Typeface, Typeface, Typeface> = fonts ?: try {
        Triple(ctx.resources.getFont(R.font.jbm_regular), ctx.resources.getFont(R.font.jbm_medium), ctx.resources.getFont(R.font.jbm_semibold))
    } catch (e: Exception) {
        Triple(Typeface.MONOSPACE, Typeface.MONOSPACE, Typeface.create(Typeface.MONOSPACE, Typeface.BOLD))
    }.also { fonts = it }

    private fun alfa(kleur: Int, a: Float) = Color.argb((a.coerceIn(0f, 1f) * 255).toInt(), Color.red(kleur), Color.green(kleur), Color.blue(kleur))

    /** Hoogte van de kop (marge boven, één regel van 11 en de ruimte eronder) in bitmap-pixels. */
    private fun kop(m: Maat, b: Float, boven: Float, onder: Float) = (boven * m.f + m.tekst(11f) * 1.25f + onder * m.f) * b

    /** Heatmap: elke positie een vlak naar zijn deel van het geheel, feller bij een grotere beweging van vandaag. */
    fun heat(ctx: Context, c: Canvas, w: Int, h: Int, b: Float, m: Maat, k: Kort) {
        val f = m.f
        val ps = k.heat
        if (ps.isEmpty()) return
        val vak = Vak(16f * f * b, kop(m, b, 14f, 8f), w - 16f * f * b, h - 16f * f * b)
        val vlakken = Vlakken.boom(ps.map { it.gewicht }, vak)
        val gat = 3f * f * b
        val hoek = 6f * f * b
        val vul = Paint(Paint.ANTI_ALIAS_FLAG)
        val (_, medium, _) = letters(ctx)
        val tk = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Kleur.TEKST; typeface = medium }
        val pc = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = alfa(Color.WHITE, .85f); typeface = medium }
        val groot = m.tekst(13f) * b
        val klein = m.tekst(11f) * b
        val pad = 8f * f * b
        ps.zip(vlakken).forEach { (p, v) ->
            val r = RectF(v.l + gat / 2, v.t + gat / 2, v.r - gat / 2, v.b - gat / 2)
            if (r.width() <= 0 || r.height() <= 0) return@forEach
            val x = p.pct
            vul.color = if (x == null || abs(x) < 0.00005) alfa(Color.WHITE, .08f)
            else alfa(if (x > 0) Kleur.OP else Kleur.NEER, .16f + .5f * min(abs(x).toFloat() / .03f, 1f))
            c.drawRoundRect(r, hoek, hoek, vul)
            // Ticker en percentage als ze passen; anders de ticker kleiner; anders niets
            for (maat in listOf(groot, klein)) {
                tk.textSize = maat
                if (tk.measureText(p.tk) + 2 * pad > r.width() || maat + 2 * pad > r.height()) continue
                val y1 = r.top + pad + maat * .8f
                c.drawText(p.tk, r.left + pad, y1, tk)
                val pt = Notatie.pct(x).tekst
                pc.textSize = klein
                val y2 = y1 + klein * 1.35f
                if (x != null && y2 + pad <= r.bottom + klein * .2f && pc.measureText(pt) + 2 * pad <= r.width()) c.drawText(pt, r.left + pad, y2, pc)
                break
            }
        }
    }

    /** Dividendmaand: de maand als kalender rechts, betaaldagen groen, vandaag met een rand, voorbije dagen zwakker. */
    fun kalender(ctx: Context, c: Canvas, w: Int, h: Int, b: Float, m: Maat, k: Kort, vandaag: LocalDate) {
        val f = m.f
        val (jaar, maand) = Vlakken.maandVan(k.maand?.maand) ?: (vandaag.year to vandaag.monthValue)
        val (eerste, n) = Vlakken.kalender(jaar, maand)
        val vak = Vak(w * .36f + 10f * f * b, 18f * f * b, w - 18f * f * b, h - 18f * f * b)
        val rijen = Vlakken.weken(eerste, n) + 1
        val rh = vak.h / rijen
        val kb = vak.w / 7
        val (regular, _, semibold) = letters(ctx)
        val ts = min(m.tekst(11f) * b, rh * .52f)
        val t = Paint(Paint.ANTI_ALIAS_FLAG).apply { textAlign = Paint.Align.CENTER; textSize = ts; typeface = regular }
        val vul = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = alfa(Kleur.OP, .55f) }
        val rand = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeWidth = max(1f, b); color = alfa(Color.WHITE, .7f) }
        val betaal = (k.maand?.lijst ?: emptyList()).mapNotNull { u ->
            try { LocalDate.parse(u.dag.take(10)).takeIf { it.year == jaar && it.monthValue == maand }?.dayOfMonth } catch (e: Exception) { null }
        }.toSet()
        listOf("ma", "di", "wo", "do", "vr", "za", "zo").forEachIndexed { i, d ->
            t.color = alfa(Color.WHITE, .5f)
            c.drawText(d, vak.l + kb * (i + .5f), vak.t + rh / 2 + ts * .35f, t)
        }
        val hoek = 6f * f * b
        val inzet = 2f * f * b
        for (d in 1..n) {
            val i = eerste + d - 1
            val l = vak.l + kb * (i % 7)
            val tp = vak.t + rh * (i / 7 + 1)
            val r = RectF(l + inzet, tp + inzet, l + kb - inzet, tp + rh - inzet)
            val dag = LocalDate.of(jaar, maand, d)
            if (d in betaal) {
                c.drawRoundRect(r, hoek, hoek, vul)
                t.typeface = semibold; t.color = Kleur.TEKST
            } else {
                t.typeface = regular; t.color = alfa(Color.WHITE, if (dag.isBefore(vandaag)) .38f else .75f)
            }
            c.drawText(d.toString(), r.centerX(), r.centerY() + ts * .35f, t)
            if (dag == vandaag) c.drawRoundRect(r, hoek, hoek, rand)
        }
    }

    /** Dagresultaten: een staaf per handelsdag rond een middenlijn, de hoogte naar de grootste beweging; vandaag rechts. */
    fun staven(c: Canvas, w: Int, h: Int, b: Float, m: Maat, k: Kort) {
        val f = m.f
        val r = k.dagReeks.takeLast(20)
        val vak = Vak(16f * f * b, kop(m, b, 12f, 8f), w - 16f * f * b, h - 12f * f * b)
        val mid = vak.t + vak.h / 2
        c.drawLine(vak.l, mid, vak.r, mid, Paint().apply { color = Kleur.SCHEIDING; strokeWidth = max(1f, b * .75f) })
        if (r.isEmpty()) return
        val gat = 3f * f * b
        val bw = min((vak.w - gat * (r.size - 1)) / r.size, 18f * f * b)
        var x = vak.r - (bw * r.size + gat * (r.size - 1))
        val mx = max(r.maxOf { abs(it.second) }, .001)
        val half = vak.h / 2 - b
        val p = Paint(Paint.ANTI_ALIAS_FLAG)
        val hoek = 2f * f * b
        r.forEach { (_, v) ->
            val hg = max(1.5f * f * b, (abs(v) / mx * half).toFloat())
            p.color = Kleur.van(Notatie.pct(v).richting)
            c.drawRoundRect(if (v >= 0) RectF(x, mid - hg, x + bw, mid) else RectF(x, mid, x + bw, mid + hg), hoek, hoek, p)
            x += bw + gat
        }
    }

    /** Spreiding: een ring met de delen in grijstinten links, het grootste deel in het midden. */
    fun ring(ctx: Context, c: Canvas, w: Int, h: Int, b: Float, m: Maat, delen: List<Pair<String, Double>>) {
        if (delen.isEmpty()) return
        val f = m.f
        val vak = Vak(18f * f * b, kop(m, b, 18f, 8f), w * .40f, h - (18f * m.f + m.tekst(11f) * 1.25f + 6f * f) * b)
        val r = min(vak.w, vak.h) / 2 * .92f
        if (r <= 0) return
        val cx = vak.l + vak.w / 2
        val cy = vak.t + vak.h / 2
        val dik = r * .34f
        val boog = RectF(cx - r + dik / 2, cy - r + dik / 2, cx + r - dik / 2, cy + r - dik / 2)
        val p = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeWidth = dik }
        val tinten = listOf(.92f, .62f, .38f, .18f)
        val som = delen.sumOf { it.second }.takeIf { it > 0 } ?: return
        var start = -90f
        val gat = if (delen.size > 1) 2f else 0f
        delen.forEachIndexed { i, (_, d) ->
            val hoek = (d / som * 360).toFloat()
            p.color = alfa(Color.WHITE, tinten[min(i, tinten.size - 1)])
            if (hoek - gat > 0) c.drawArc(boog, start + gat / 2, hoek - gat, false, p)
            start += hoek
        }
        val (_, _, semibold) = letters(ctx)
        val t = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Kleur.TEKST; typeface = semibold; textAlign = Paint.Align.CENTER; textSize = min(m.tekst(13f) * b, (r - dik) * .8f) }
        c.drawText(Math.round(delen[0].second * 100).toString() + "%", cx, cy + t.textSize * .35f, t)
    }

    /** Punten met twee decimalen: +0,58 pt. */
    fun punten(fractie: Double): String = (if (fractie >= 0) "+" else "−") + String.format(java.util.Locale.forLanguageTag("nl-NL"), "%.2f", abs(fractie) * 100) + " pt"

    /** Bijdrage vandaag: per positie een regel met ticker, een balk vanaf het midden en de punten. */
    fun bijdrage(ctx: Context, c: Canvas, w: Int, h: Int, b: Float, m: Maat, k: Kort) {
        val l = k.bijdrage
        if (l.isEmpty()) return
        val f = m.f
        val vak = Vak(18f * f * b, kop(m, b, 18f, 6f), w - 18f * f * b, h - (18f * f + m.tekst(11f) * 1.25f + 8f * f) * b)
        val rh = vak.h / 6
        val (_, medium, _) = letters(ctx)
        val ts = min(m.tekst(12f) * b, rh * .62f)
        val tk = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Kleur.TEKST; typeface = medium; textSize = ts }
        val pt = Paint(Paint.ANTI_ALIAS_FLAG).apply { typeface = medium; textSize = ts; textAlign = Paint.Align.RIGHT }
        val tkW = tk.measureText("WWWW") + 8f * f * b
        val ptW = pt.measureText("−0,00 pt") + 8f * f * b
        val links = vak.l + tkW
        val rechts = vak.r - ptW
        val mid = (links + rechts) / 2
        val mx = l.maxOf { abs(it.second) }
        val bh = min(8f * f * b, rh * .4f)
        val balk = Paint(Paint.ANTI_ALIAS_FLAG)
        c.drawLine(mid, vak.t, mid, vak.t + rh * l.size, Paint().apply { color = Kleur.SCHEIDING; strokeWidth = max(1f, b * .75f) })
        l.forEachIndexed { i, (naam, v) ->
            val cy = vak.t + rh * (i + .5f)
            val kl = if (v >= 0) Kleur.OP else Kleur.NEER
            c.drawText(naam, vak.l, cy + ts * .35f, tk)
            val lengte = max(1.5f * f * b, ((rechts - links) / 2 * (abs(v) / mx)).toFloat())
            balk.color = kl
            c.drawRoundRect(if (v >= 0) RectF(mid, cy - bh / 2, mid + lengte, cy + bh / 2) else RectF(mid - lengte, cy - bh / 2, mid, cy + bh / 2), 2f * f * b, 2f * f * b, balk)
            pt.color = kl
            c.drawText(punten(v), vak.r, cy + ts * .35f, pt)
        }
    }

    private val MND = listOf("jan.", "feb.", "mrt.", "apr.", "mei", "jun.", "jul.", "aug.", "sep.", "okt.", "nov.", "dec.")

    /** Dagenraster: 13 weken als kolommen, maandag tot en met vrijdag als rijen, een vakje per handelsdag; vandaag met rand. */
    fun raster(ctx: Context, c: Canvas, w: Int, h: Int, b: Float, m: Maat, k: Kort) {
        val r = k.dagReeks
        val f = m.f
        val laatste = try { LocalDate.parse(r.lastOrNull()?.first ?: k.gemeten!!.take(10)) } catch (e: Exception) { return }
        val per = r.toMap()
        val vak = Vak(18f * f * b, kop(m, b, 16f, 8f), w - 18f * f * b, h - (16f * f + m.tekst(11f) * 1.3f + 6f * f) * b)
        val gat = 4f * f * b
        val cw = (vak.w - gat * 12) / 13
        val ch = (vak.h - gat * 4) / 5
        val ma = laatste.minusDays((laatste.dayOfWeek.value - 1).toLong())
        val vul = Paint(Paint.ANTI_ALIAS_FLAG)
        val rand = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeWidth = max(1f, b); color = alfa(Color.WHITE, .7f) }
        val (regular, _, _) = letters(ctx)
        val t = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = alfa(Color.WHITE, .55f); typeface = regular; textSize = m.tekst(11f) * b }
        val hoek = 3f * f * b
        var vorigeMaand = -1
        for (kol in 0 until 13) {
            val week = ma.minusWeeks((12 - kol).toLong())
            val x = vak.l + kol * (cw + gat)
            if (week.plusDays(4).monthValue != vorigeMaand) {
                val mnd = week.plusDays(4).monthValue
                if (kol < 12 || vorigeMaand == -1) c.drawText(MND[mnd - 1], x, h - (16f * f) * b, t)
                vorigeMaand = mnd
            }
            for (rij in 0 until 5) {
                val d = week.plusDays(rij.toLong())
                if (d.isAfter(laatste)) continue
                val y = vak.t + rij * (ch + gat)
                val rr = RectF(x, y, x + cw, y + ch)
                val v = per[d.toString()]
                vul.color = if (v == null) alfa(Color.WHITE, .05f) else if (abs(v) < .00005) alfa(Color.WHITE, .12f)
                else alfa(if (v > 0) Kleur.OP else Kleur.NEER, .18f + .6f * min(abs(v).toFloat() / .02f, 1f))
                c.drawRoundRect(rr, hoek, hoek, vul)
                if (d == laatste) c.drawRoundRect(rr, hoek, hoek, rand)
            }
        }
    }
}
