"""
printer_service.py — Agente Local de Impresión Térmica ESC/POS
AlcaldeLiquorBar POS — Ejecutar en la PC de la Caja

Instalar dependencias:
  pip install flask flask-cors python-escpos

Ejecutar:
  python printer_service.py

El frontend Next.js se conecta en: http://127.0.0.1:5050
"""

from flask import Flask, request, jsonify
from flask_cors import CORS

app = Flask(__name__)

# Permite peticiones desde el dominio de Vercel y localhost (desarrollo)
CORS(app, resources={r"/*": {"origins": [
    "https://alcaldeliquorbar.vercel.app",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
]}})

# ── Configuración de Impresora ──────────────────────────────────────────────
USE_NETWORK   = True          # True = Red/LAN  |  False = USB directo
PRINTER_IP    = "192.168.1.100"
PRINTER_PORT  = 9100
USB_VENDOR_ID  = 0x0416       # Ajusta al VID de tu impresora
USB_PRODUCT_ID = 0x5011       # Ajusta al PID de tu impresora
# ───────────────────────────────────────────────────────────────────────────


def get_printer():
    if USE_NETWORK:
        from escpos.printer import Network
        return Network(PRINTER_IP, port=PRINTER_PORT, timeout=5)
    from escpos.printer import Usb
    return Usb(USB_VENDOR_ID, USB_PRODUCT_ID, timeout=5)


def fmt_money(value):
    """Formatea un número como moneda colombiana."""
    try:
        return f"${float(value or 0):,.0f}".replace(",", ".")
    except (TypeError, ValueError):
        return "$0"


@app.route("/health", methods=["GET"])
def health():
    """Endpoint de estado — el frontend lo consulta para saber si el agente está activo."""
    return jsonify({"status": "online", "service": "AlcaldeLiquorBar ESC/POS Bridge"}), 200


@app.route("/print-receipt", methods=["POST"])
def print_receipt():
    """
    Recibe los datos de la tirilla y los imprime directamente vía ESC/POS.
    Abre el cajón monedero automáticamente si open_drawer=true (pago en efectivo).
    """
    data           = request.get_json(force=True)
    items          = data.get("items", [])
    payment_method = str(data.get("payment_method", "efectivo")).upper()
    open_drawer    = bool(data.get("open_drawer", payment_method == "EFECTIVO"))

    try:
        p = get_printer()

        # ── Encabezado ────────────────────────────────────────────
        p.set(align="center", bold=True, width=2, height=2)
        p.text("AlcaldeLiquorBar\n")
        p.set(align="center", bold=False, width=1, height=1)
        p.text("Licorera y Barra\n")
        p.text(f"Factura No: {data.get('invoice_number', '')}\n")
        p.text(f"Fecha: {data.get('date', '')}\n")
        p.text(f"Atendio: {data.get('cashier', '')}  |  {data.get('reference', '')}\n")
        p.text("-" * 32 + "\n")

        # ── Ítems ─────────────────────────────────────────────────
        p.set(align="left", bold=False)
        for item in items:
            name = str(item.get("name", ""))[:20]
            qty  = item.get("quantity", 1)
            sub  = fmt_money(item.get("subtotal", 0))
            line = f"{qty}x {name:<20} {sub:>8}"
            p.text(line[:42] + "\n")

        p.text("-" * 32 + "\n")

        # ── Totales ───────────────────────────────────────────────
        p.set(align="right")
        p.text(f"Subtotal:  {fmt_money(data.get('subtotal', 0))}\n")
        if float(data.get("discount", 0) or 0) > 0:
            p.text(f"Descuento: -{fmt_money(data.get('discount', 0))}\n")
        if float(data.get("tip", 0) or 0) > 0:
            p.text(f"Propina vol.: +{fmt_money(data.get('tip', 0))}\n")

        p.set(align="right", bold=True, width=1, height=2)
        p.text(f"TOTAL: {fmt_money(data.get('total', 0))}\n")

        # ── Pago ──────────────────────────────────────────────────
        p.set(align="left", bold=False, width=1, height=1)
        p.text(f"Pago: {payment_method}\n")
        if payment_method == "EFECTIVO" and data.get("cash_received") is not None:
            p.text(f"Recibido: {fmt_money(data.get('cash_received'))}\n")
            p.text(f"Cambio:   {fmt_money(data.get('change_given', 0))}\n")

        # ── Pie de página ─────────────────────────────────────────
        p.text("\n")
        p.set(align="center")
        p.text("Gracias por su compra!\n")
        p.text("Prohibido el expendio a menores de 18 anos\n")
        p.text("Ley 124 de 1994\n\n\n")

        # ── Cajón monedero (ESC p 0 25 250) ──────────────────────
        if open_drawer:
            p.cashdraw(2)

        p.cut()
        p.close()

        return jsonify({"ok": True}), 200

    except Exception as exc:
        return jsonify({"ok": False, "error": str(exc)}), 500


if __name__ == "__main__":
    print("[AlcaldeLiquorBar] Agente ESC/POS activo en http://127.0.0.1:5050")
    app.run(host="127.0.0.1", port=5050, debug=False)
