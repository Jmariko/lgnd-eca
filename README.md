# FUEL-IT ECA · Desktop Dashboard

An offline dashboard for reading ethanol content from an ESP32 Bluetooth sensor.  
Open `index.html` in **Chrome or Edge** — no install required.

---

## Quick Start

1. Open `index.html` in Chrome or Edge (must be v85+)
2. Click **CONNECT SENSOR** → select your ESP32 from the Bluetooth picker
3. Live data streams to the dash

> **No sensor yet?** Click CONNECT SENSOR → Cancel, then the demo banner appears. Click **DEMO MODE** to see simulated data.

---

## Browser Requirements

| Browser | Works |
|---------|-------|
| Chrome 85+ (Windows/Mac) | ✅ |
| Edge 85+ (Windows) | ✅ |
| Chrome for Android | ✅ |
| Firefox | ❌ (no Web Bluetooth) |
| Safari | ❌ (no Web Bluetooth) |

> On Windows, you may need to enable `chrome://flags/#enable-web-bluetooth`

---

## ESP32 Firmware

Your ESP32 needs to send data over BLE UART. The app supports two common service setups:

### Option 1 — Nordic UART Service (NUS) — Recommended

Use the **NimBLE** or **ESP32 BLE Arduino** library.

```cpp
#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLEUtils.h>
#include <BLE2902.h>

#define SERVICE_UUID        "6E400001-B5BA-F393-E0A9-E50E24DCCA9E"
#define CHARACTERISTIC_UUID "6E400003-B5BA-F393-E0A9-E50E24DCCA9E"

BLECharacteristic *pCharacteristic;
bool deviceConnected = false;

class ServerCallbacks : public BLEServerCallbacks {
  void onConnect(BLEServer* s)    { deviceConnected = true; }
  void onDisconnect(BLEServer* s) { deviceConnected = false; s->startAdvertising(); }
};

void setup() {
  BLEDevice::init("Fuel-It ECA");
  BLEServer *pServer = BLEDevice::createServer();
  pServer->setCallbacks(new ServerCallbacks());

  BLEService *pService = pServer->createService(SERVICE_UUID);
  pCharacteristic = pService->createCharacteristic(
    CHARACTERISTIC_UUID,
    BLECharacteristic::PROPERTY_NOTIFY
  );
  pCharacteristic->addDescriptor(new BLE2902());
  pService->start();

  BLEAdvertising *pAdv = BLEDevice::getAdvertising();
  pAdv->addServiceUUID(SERVICE_UUID);
  pAdv->start();
}

void loop() {
  if (deviceConnected) {
    // Read your ethanol sensor here
    float ethanol = readEthanolSensor();   // 0.0 – 100.0
    float tempF   = readTempSensor();      // Fahrenheit
    float snr     = 38.0;                  // optional

    // Format: JSON (recommended)
    char buf[64];
    snprintf(buf, sizeof(buf),
      "{\"e\":%.1f,\"t\":%.1f,\"snr\":%.0f}\n",
      ethanol, tempF, snr);

    pCharacteristic->setValue((uint8_t*)buf, strlen(buf));
    pCharacteristic->notify();
  }
  delay(250); // ~4 Hz
}
```

### Option 2 — Simple CSV format

The app also understands bare CSV:
```
74.2,93.2
```
(First field = ethanol %, second = temp °F)

### Option 3 — Key:Value format
```
E:74.2,T:93.2,SNR:38
```

---

## Wiring (GM Flex Fuel Sensor)

```
GM Flex Fuel Sensor → ESP32
─────────────────────────────
Signal (freq + temp) → GPIO 4   (interrupt capable)
+12V (with inline 220Ω) or 5V   → 5V pin
GND                              → GND
```

The GM flex fuel sensor outputs:
- **Frequency** → ethanol %: 50 Hz = E0, 150 Hz = E100  
  Formula: `ethanol = (frequency - 50) / 1.0`
- **Duty cycle** → temperature:  
  Formula: `tempC = 1/(0.00000040265 * duty_microseconds) - 246.4`

### ESP32 Frequency Reading Code

```cpp
volatile uint32_t lastRise = 0;
volatile float    freqHz   = 0;
volatile uint32_t highTime = 0;

void IRAM_ATTR onRise() { lastRise = micros(); }
void IRAM_ATTR onFall() {
  uint32_t now = micros();
  highTime = now - lastRise;
  freqHz   = 1000000.0 / (now - lastRise); // rough — use period instead
}

// Better: measure period between two rising edges
volatile uint32_t periodUs = 0, prevRise = 0;
void IRAM_ATTR onEdge() {
  uint32_t t = micros();
  periodUs   = t - prevRise;
  prevRise   = t;
}

float getEthanol() {
  if (periodUs == 0) return 0;
  float hz = 1000000.0 / periodUs;
  return constrain((hz - 50.0), 0, 100);
}

float getTempF() {
  // highTime in microseconds, convert duty to temp
  float tempC = 1.0 / (0.00000040265 * highTime) - 246.4;
  return tempC * 9.0/5.0 + 32.0;
}
```

---

## Data Format Reference

The app auto-detects these formats (newline-terminated):

| Format | Example |
|--------|---------|
| JSON | `{"e":74.2,"t":93.2,"snr":38}` |
| Key:Value | `E:74.2,T:93.2,SNR:38` |
| CSV | `74.2,93.2` |
| Spaced | `E74.2 T93.2` |

---

## Troubleshooting

**Bluetooth picker is empty**
- Make sure ESP32 is powered and advertising
- Check the BLE service UUID matches (SERVICE_UUID in app.js)
- Try resetting the ESP32

**Device shows but no data**
- Open DevTools (F12) → Console for error messages
- Verify the characteristic UUID in app.js matches your firmware
- Check your sensor output with a serial monitor first

**"Web Bluetooth not available"**
- Must use Chrome or Edge
- On Linux: run Chrome with `--enable-experimental-web-platform-features`
- On Windows: enable in `chrome://flags`

---

## Files

```
fuel-eca/
├── index.html   — Main dashboard
├── style.css    — Dark racing theme
├── app.js       — BLE logic + gauge + calculator
└── README.md    — This file
```
