# OPC UA temperature gateway

Run one gateway process per mapped tag on a machine that can reach the OPC UA server and the Gasket installation. The gateway polls a numeric scalar temperature tag over `opc.tcp` with Basic256Sha256 SignAndEncrypt. Give its account read access to the tag. The reading uses the gauge meter’s unit, so pick the unit the tag already reports, such as °C or °F.

## Map the tag

1. Export the OPC UA server's public certificate from a trusted source. With the checkout's dependencies installed, run `pnpm opcua:gateway fingerprint /path/to/server.der` to get its SHA-256 fingerprint. PEM and DER files are supported.
2. Run `pnpm opcua:gateway keygen /path/to/private/gateway.token`. The command writes the credential to a private file and prints its SHA-256 digest.
3. Sign in to Gasket as the owner. On the asset page, add a gauge meter in **Meters**. Open **Map an OPC UA temperature tag** and enter the Node ID, both SHA-256 values and the feed freshness interval. Choose an interval longer than the normal gap between source timestamps. Save and copy the Mapping ID shown under the meter’s mapping.
4. In **PM schedules**, add a schedule on that gauge and set the threshold direction and value. For example, set a trigger above 80 °C with a reset at 75 °C. Use zero sustain minutes to make the first qualifying reading eligible.

## Run the gateway

Save a configuration file on the gateway host. Paths are relative to the configuration file unless absolute.

```json
{
  "endpoint": "opc.tcp://oven-controller.example:4840/opcua",
  "nodeId": "ns=2;s=OvenTemperature",
  "serverCertificate": "server.der",
  "gasketOrigin": "https://maintenance.example",
  "mappingId": "the-mapping-id-from-the-asset-page",
  "tokenFile": "gateway.token",
  "stateDir": "gateway-state",
  "pollMs": 1000
}
```

Run `pnpm opcua:gateway run /path/to/gateway.json` with the checkout’s pinned Node version. On first run the gateway creates an application certificate at `gateway-state/pki/own/certs/client_certificate.pem`. If the OPC UA server requires a trusted client certificate, add that public certificate to the server's trust list. Keep the gateway's state directory private. For a server that requires user authentication, add `userName` and `passwordFile` to the JSON, with the password stored in a separate private file.

The asset page shows the last fresh temperature with its source time, or **Unknown** with a stale, disconnected or quality status. The current state is read when the page loads. A repeated server value with an unchanged source timestamp ages into **Stale**. Late or uncertain numeric samples remain in reading history with their quality and cannot fire the threshold. Threshold sustain and reset use the original precision of the OPC UA timestamps. The gateway keeps up to 10,000 pending events on disk, replays them in order after Gasket becomes reachable and resumes after a restart. Polling pauses at the buffer limit. Gasket keeps one reading for the same gauge, pinned tag, source time and value, with the quality recorded on first receipt.

To revoke a gateway, remove the mapping from the asset page. To rotate either credential or the pinned server certificate, create a new mapping and point the gateway at it with a new state directory. Reading history stays on the original meter.

The installation archive retains the mapping and readings with their source time and quality. It excludes the gateway credential digest. The restored feed shows **Unknown** until the owner removes the inactive mapping and sets up a new one with a fresh gateway token.
