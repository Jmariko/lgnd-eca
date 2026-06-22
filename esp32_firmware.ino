#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLEUtils.h>
#include <BLE2902.h>

// ── BLE UUIDs (Nordic UART Service — matches the dashboard) ──
#define SERVICE_UUID        "6E400001-B5BA-F393-E0A9-E50E24DCCA9E"
#define CHARACTERISTIC_UUID "6E400003-B5BA-F393-E0A9-E50E24DCCA9E"

BLECharacteristic *pCharacteristic;
bool deviceConnected = false;

// ── FLEX FUEL SENSOR WIRING ──────────────────────────────────
// Signal wire → GPIO 21 (or any interrupt-capable pin)
// Sensor outputs a 50–150 Hz square wave:
//   50 Hz  = 0% ethanol (straight gas)
//   150 Hz = ~85% ethanol (E85)
//   Duty cycle encodes fuel temperature
// ─────────────────────────────────────────────────────────────
#define FLEX_PIN 32

// ── FREQUENCY MEASUREMENT ────────────────────────────────────
volatile unsigned long lastRiseUs = 0;
volatile unsigned long periodUs   = 0;
volatile uint32_t      highUs     = 0;   // for duty cycle / temp

void IRAM_ATTR onRise() {
  unsigned long now = micros();
  if (lastRiseUs > 0) periodUs = now - lastRiseUs;
  lastRiseUs = now;
}

// Convert sensor frequency to ethanol %
// 50 Hz = 0%, 150 Hz = 85%  (linear per GM spec)
float freqToEthanol(float hz) {
  if (hz < 50.0f)  hz = 50.0f;
  if (hz > 150.0f) hz = 150.0f;
  return ((hz - 50.0f) / 100.0f) * 85.0f;
}

// Convert duty cycle to fuel temperature °F
// GM spec: 1–5ms pulse width over a 10ms period → -40°F to 257°F
// Simplified: use duty% linearly mapped
float dutyToTempF(float dutyPct) {
  return -40.0f + dutyPct * (257.0f - (-40.0f)) / 100.0f;
}

class MyServerCallbacks : public BLEServerCallbacks {
  void onConnect(BLEServer* pServer) {
    deviceConnected = true;
    Serial.println("Client connected");
  }
  void onDisconnect(BLEServer* pServer) {
    deviceConnected = false;
    Serial.println("Client disconnected — restarting advertising");
    pServer->startAdvertising();
  }
};

void setup() {
  Serial.begin(115200);
  Serial.println("LGND ECA booting...");

  // Flex fuel sensor interrupt
  pinMode(FLEX_PIN, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(FLEX_PIN), onRise, RISING);

  // Init BLE
  BLEDevice::init("LGND ECA");
  BLEServer *pServer = BLEDevice::createServer();
  pServer->setCallbacks(new MyServerCallbacks());

  BLEService *pService = pServer->createService(SERVICE_UUID);
  pCharacteristic = pService->createCharacteristic(
    CHARACTERISTIC_UUID,
    BLECharacteristic::PROPERTY_NOTIFY
  );
  pCharacteristic->addDescriptor(new BLE2902());
  pService->start();

  BLEAdvertising *pAdvertising = BLEDevice::getAdvertising();
  pAdvertising->addServiceUUID(SERVICE_UUID);
  pAdvertising->setScanResponse(true);
  pAdvertising->setMinPreferred(0x06);
  BLEDevice::startAdvertising();

  Serial.println("BLE advertising as 'Fuel-It ECA' — waiting for connection");
}

void loop() {
  if (deviceConnected) {
    // Snapshot volatile ISR values
    noInterrupts();
    unsigned long p = periodUs;
    interrupts();

    float hz      = (p > 0) ? (1000000.0f / (float)p) : 0.0f;
    float ethanol = freqToEthanol(hz);

    // Placeholder temp — replace with real duty-cycle measurement
    // when you've wired the sensor duty cycle to a separate pin/timer
    float tempF = 93.2f;

    // Simple SNR proxy: stability of period readings
    // (0 if no signal, 38 as placeholder when receiving)
    float snr = (hz > 45.0f && hz < 155.0f) ? 38.0f : 0.0f;

    char buf[64];
    snprintf(buf, sizeof(buf),
      "{\"e\":%.1f,\"t\":%.1f,\"snr\":%.0f}\n",
      ethanol, tempF, snr);

    pCharacteristic->setValue((uint8_t*)buf, strlen(buf));
    pCharacteristic->notify();

    Serial.print("Sending: ");
    Serial.println(buf);
  }

  delay(100);   // 10 readings per second (was 250ms / 4Hz)
}
