package nl.svgbml.investeringstracker

import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.RectF
import android.graphics.Shader
import kotlin.math.roundToInt

/** Een punt zonder Android-klassen, zodat het rekenwerk ook in een gewone unittest draait. */
data class Pt(val x: Float, val y: Float)

/** Eén stuk van de vloeiende lijn: een kubische Bézier van het vorige punt via c1 en c2 naar p. */
data class Boog(val c1: Pt, val c2: Pt, val p: Pt)

object Grafiek {
    /** Gelijkmatig uitdunnen tot hoogstens max punten; het eerste en laatste punt blijven. */
    fun uitdunnen(v: List<Double>, max: Int = 60): List<Double> {
        if (v.size <= max || max < 2) return v
        return List(max) { i -> v[(i * (v.size - 1).toDouble() / (max - 1)).roundToInt()] }
    }

    /**
     * Catmull-Rom naar Bézier: een vloeiende lijn die door alle punten gaat. De eerste en laatste stukken gebruiken
     * het eindpunt zelf als buurpunt. De controlepunten blijven verticaal tussen hun twee punten, zodat de lijn niet
     * boven het hoogste of onder het laagste punt uitschiet.
     */
    fun glad(p: List<Pt>): List<Boog> {
        if (p.size < 2) return emptyList()
        return (0 until p.size - 1).map { i ->
            val p0 = p[maxOf(i - 1, 0)]
            val p1 = p[i]
            val p2 = p[i + 1]
            val p3 = p[minOf(i + 2, p.size - 1)]
            val lo = minOf(p1.y, p2.y)
            val hi = maxOf(p1.y, p2.y)
            val c1 = Pt(p1.x + (p2.x - p0.x) / 6f, (p1.y + (p2.y - p0.y) / 6f).coerceIn(lo, hi))
            val c2 = Pt(p2.x - (p3.x - p1.x) / 6f, (p2.y - (p3.y - p1.y) / 6f).coerceIn(lo, hi))
            Boog(c1, c2, p2)
        }
    }

    /** De punten van de reeks (0 tot 100) in een vlak: van rand tot rand, het laagste punt op 12% boven de onderrand. */
    fun punten(reeks: List<Double>, vlak: RectF, lijn: Float): List<Pt> {
        val v = uitdunnen(reeks)
        if (v.size < 2) return emptyList()
        val boven = vlak.top + lijn / 2f
        val onder = vlak.bottom - vlak.height() * 0.12f
        return v.mapIndexed { i, x ->
            Pt(vlak.left + vlak.width() * i / (v.size - 1), onder - (onder - boven) * (x.toFloat().coerceIn(0f, 100f) / 100f))
        }
    }

    /**
     * Tekent de lijn met de vulling eronder in vlak. doorlopend: lijn en vulling krijgen samen een horizontaal verloop
     * in dekking (6% links, 55% op de helft, 100% vanaf 80%), zodat de tekst ervoor leesbaar blijft.
     */
    fun teken(c: Canvas, vlak: RectF, reeks: List<Double>, kleur: Int, lijn: Float, vulling: Float, doorlopend: Boolean) {
        val pts = punten(reeks, vlak, lijn)
        if (pts.size < 2) return
        val pad = Path().apply {
            moveTo(pts[0].x, pts[0].y)
            glad(pts).forEach { cubicTo(it.c1.x, it.c1.y, it.c2.x, it.c2.y, it.p.x, it.p.y) }
        }
        val dicht = Path(pad).apply {
            lineTo(vlak.right, vlak.bottom)
            lineTo(vlak.left, vlak.bottom)
            close()
        }
        val top = pts.minOf { it.y }
        val laag = if (doorlopend) c.saveLayer(vlak, null) else -1
        val vul = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            shader = LinearGradient(0f, top, 0f, vlak.bottom, metDekking(kleur, vulling), metDekking(kleur, 0f), Shader.TileMode.CLAMP)
        }
        c.drawPath(dicht, vul)
        val streep = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = lijn
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
            color = kleur
        }
        c.drawPath(pad, streep)
        if (doorlopend) {
            val masker = Paint().apply {
                xfermode = PorterDuffXfermode(PorterDuff.Mode.DST_IN)
                shader = LinearGradient(
                    vlak.left, 0f, vlak.right, 0f,
                    intArrayOf(metDekking(Color.BLACK, .06f), metDekking(Color.BLACK, .55f), Color.BLACK, Color.BLACK),
                    floatArrayOf(0f, .5f, .8f, 1f), Shader.TileMode.CLAMP,
                )
            }
            c.drawRect(vlak, masker)
            c.restoreToCount(laag)
        }
    }

    fun metDekking(kleur: Int, a: Float): Int = Color.argb((a * 255).roundToInt().coerceIn(0, 255), Color.red(kleur), Color.green(kleur), Color.blue(kleur))
}
