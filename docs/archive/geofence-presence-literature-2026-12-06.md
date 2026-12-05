# Geofence presence: literature notes (2026-12-06)

Backlog 15.4. The final defense panel (2026-12-03) asked how DentiSys makes sure Students are inside the classroom during attendance, and asked for related literature. Owner ruling (2026-12-06): record the findings; no design is chosen yet.

Method: four web searches. These notes come from the search summaries; the papers were not read in full. Check each paper before citing it in the manuscript.

## Findings

1. **GPS alone does not prove presence indoors.** A UiTM geofencing attendance prototype names unreliable indoor GPS as its main constraint. In the USTP study below, geofence accuracy fell from 92.18% in open areas to 71.33% in urban settings. Several papers state that faked GPS coordinates look identical to real ones.
2. **Layered checks are the common answer.** Nwabuwe et al. (2023) combine a rotating QR code, polygonal geofencing and device binding, and report that a range of fraud attempts were blocked in testing. Other papers note that a rotating code alone can still be forwarded during its lifetime, so the location check stays needed. AttendEase adds device binding and a distance check to time-limited QR codes.
3. **Bluetooth beacons locate a phone to the room best,** because transmit power can be tuned to the room. Their weakness: a crowded room or a phone in a pocket can block the signal (Seoul National University study). Browsers on iPhone have no Bluetooth access, so DentiSys could not use this without a native app.
4. **Wi-Fi checks prove a network connection, not the room.** A student just outside the classroom wall shows the same Wi-Fi signal strength as one inside, and Wi-Fi scanning drains more battery than Bluetooth. Browsers cannot read which Wi-Fi network a phone is on.
5. **Local study.** Fernandez et al. (2024, USTP) built a facial recognition and geofencing attendance tracker for Cagayan de Oro City police officers: face recognition about 99% accurate in ideal conditions, geofencing 92.18% (open areas) and 71.33% (urban). The authors state that single technologies fail to prevent proxy attendance, which supports DentiSys's combined face and geofence design. No Philippine university study combining both for Students was found.
6. **Gap.** No peer-reviewed study was found that measures how often faked GPS gets past detection; claims about detecting fake locations come mostly from vendor blogs.

## Options this suggests for DentiSys (not decided)

DentiSys runs in the browser, which rules out Bluetooth beacons and reading the Wi-Fi network.

- **Rotating room code:** the session screen in the room shows a QR or short code that changes every few seconds; Students scan or type it before the geofence and face checks. The option the literature uses most often, and one a browser can do.
- **Campus network check:** the server accepts check-in only from the campus network's public IP address. Students on mobile data would need manual attendance.
- **Document the limit:** keep the current design and state the accepted limits (BIO-009) with these sources in the manuscript.

## Sources

- [Fraud Mitigation in Attendance Monitoring Systems (UEA)](https://ueaeprints.uea.ac.uk/93712/1/Paper_104_Fraud_Mitigation_in_Attendance_Monitoring_Systems.pdf)
- [A Session Bound Attendance Protocol with Rotating QR Codes (IJACSA)](https://thesai.org/Downloads/Volume17No10/Paper_2-A_Session_Bound_Attendance_Protocol_with_Rotating_QR_Codes.pdf)
- [AttendEase: Fraud Resistant Attendance Tracking (IJACSA)](https://thesai.org/Downloads/Volume17No9/Paper_23-AttendEase_Fraud_Resistant_Attendance_Tracking.pdf)
- [IJIRT attendance paper](https://ijirt.org/publishedpaper/IJIRT209673_PAPER.pdf)
- [Smartphone classroom attendance with Wi-Fi and Bluetooth (SNU)](https://mmlab.snu.ac.kr/html/publications/docs/attendance_mckwak.pdf)
- [Classroom Attendance Systems Based on BLE Indoor Positioning (MDPI)](https://mdpi.com/2078-2489/11/6/329)
- [BSSID based Monitoring Class Attendance System Using WiFi (IEEE)](https://ieeexplore.ieee.org/abstract/document/9032699)
- [UiTM geofencing attendance paper](https://journal.uitm.edu.my/ojs/index.php/JMCS/article/download/9707/5295/38494)
- [Facial and Geofencing-Based Attendance Tracking System for Deployed Personnel (USTP)](https://mjst.ustp.edu.ph/index.php/mjst/article/view/2478)
