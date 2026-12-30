/**
 * Instalador para iPhone / iPad: un perfil de configuración de Apple con un
 * "web clip" a pantalla completa. Es la forma gratis (sin App Store ni cuenta de
 * desarrollador) de que un link INSTALE la app, y la única que garantiza que no
 * aparezca la barra de Safari: FullScreen + IgnoreManifestScope.
 * https://developer.apple.com/documentation/devicemanagement/webclip
 *
 * Los UUID y los PayloadIdentifier son fijos a propósito: al instalarlo de nuevo,
 * iOS reemplaza el anterior en vez de sumar otro ícono.
 */

// La dirección de siempre, aunque se baje desde una versión de prueba.
const URL_APP = 'https://web-beryl-alpha-91.vercel.app/login';

// public/apple-touch-icon.png. Si cambia el icono: base64 -w0 public/apple-touch-icon.png
const ICONO =
  'iVBORw0KGgoAAAANSUhEUgAAALQAAAC0CAIAAACyr5FlAAANf0lEQVR4AeydCVBV1xnHITriAsFxw+po47ijONZk1GBpMZKKqA2upG6ICoJg0Iqi4oZLjIFHBWxEgwuaSUTbJFpFBIxTlDFqQp26TzMKOjqKILIKMzrtV198kse9j3vPu5zz3Xc/58zl3HO+75zv/L+f592Fp2/8l/6QAjIKvOFEf0gBGQUIDhlhqNnJieAgCmQVIDhkpaEOgoMYkFWA4JCVhjoIDgYGjOJCcBgl0wzrJDgYRDOKC8FhlEwzrJPgYBDNKC4Eh1EyzbBOgoNBNKO4EBxGyTTDOjWFg2F+ckGsAMGBODmiQyM4RGcA8fwEB+LkiA6N4BCdAcTzExyIkyM6NIJDdAYQz09wiE4O4vkJDsTJER0awSE6A4jnJzgQJ0d0aASH6Awgnp/gQJwc0aERHKIzgHh+ggNxckSHhhcO0crQ/PRdWWJAXgHaOeS1MXwPwYEIgZKSR4mJCe+8M+ytt3oOGzY0KGjajh2p9+7dExUiwSFKeet5L1266Ov7e6ChtLQU+p48eXLhwgVgxcdnVFKSCVr4F4KDv+YSM96/fz84eE5tba1En5NTSkpyaOj8+vp6yd7mayQ4mk9bFSPPnx8iR4Z5lNzc3IiIcHOd25Hg4Ca17ESff7775s2bst2vOr777rTJlPjqTPqntq0Eh7Z6qh6tpqYmNTVFoRtYFhScU2hsvxnBYb+Gdo1w8OCByspK5UOsXr1KubGdlgSHnQLa6w6fKaqGKC4uhvsaVS7MxgQHs3QaOGZk7C8rK1M70KVLl9S6sNkTHGy6aeAFtycpKckMAz18+JDBi8GF4GAQTRuX3bt3MWwbMLeLSys4cigEBweRJaaAx6C7dqVJdChoGjBgoAIrDUwMAocGSmk7RELCp8+ePWMYs3Xr1n5+7zM4MrgQHAyi2euSn5+fmXmIbZTY2JXu7u5svmq9CA61itlrX1VVFROzjG2UgIDxISHz2HwZvAgOBtHscomLWwWv5hmGCA6e+9lnOxkcmV0IDmbpWBwzMzOPHTum1nPWrNn5+Wfj4zeqdbTTnuCwU0AV7pcvX4ZtQ7mDq6vrwoXhP/74r82bt/Ts+WvljlpZEhxaKdnEOA8ePAgJCX7+/HkTdi+74ZZk2bKY8+cvrFq1umPHji/bBBwIDqWiQ3b37EmfM2eWr+/vBg7s7+U1KCDAPzZ2+dGj31ZXV9sepaKiYsGCeeXl5bbNzL1wbVFQcH7x4o/c3NzMLYKO9NvnCoQvKiqKior09h65adPG/Px8OIVHFHDTcf36dbiGiI7+6O23f7NiRczjxyWSg925cycw8I9gLNnbsHHEiBFnz56DawuBu0XDeGjnaKiGRD01NQW2iuPH/yHR96qpvr7+8OHDfn5jjh49+qrt55/was3f/w/Ax8/n8j9Wr47LzDzSo0dPeRPePQSHLcVXroxV/stX8NkRHb14yBCvsLAFW7d+PH/+PE/PAevXrwN0bM3h5NSvX/9Tp3LDwhbaNuPfS3DIag45PnToK9lumY7KyoqcnBx4b3L6dB68d5Wxet08ZozfN998279//9dNaGoEh0Qq4J4Crh8hxxJ9mjaFhoalp+9p166dpqNqNhjBISFlRER4Xl6eRIemTdu2JcTFrXF2dtZ0VC0HIzis1QwNXZCbm2PdqvX5pk1bgoKCtB5V4/EIjl8ICtcZTZPxCw+Wk1Gjfjt79mwWT74+BMdrvYEMDtcZMB88yYAj/kJw/D9H3K5AYTJPT88+ffpABX8hOJyAjPDwMA5XoGYa+vbta67gPxodDs5kABCqvsIE9gKL0eHgc9faMMGFhYUNTzHXDQ0HfJpwuDexSj88ZYeHp1aNOE8NCgd8msAz0OzsbCFZ2bJlMwQgZGpVk2oJh6qJxRpHRkZwuwJtvNLbt2+r/Yps40E4tBgODvgrC3vGqVOnOIhrY4rk5O1sv2ZsY0zNuwwHh9g9w5K/urq67du3W05xVgwEB5I9w8LB11//vaqqynKKsGIgOJDsGRYIYPPgf69kmV1JxRBwYNszLIm5fPmypY6wYgg4Fi3i8fsZDNm9efMGgxc3FweHw7xn8HnXypCzmpoaBi9uLg4OR1RUpMDnGU1mEdht0kaggcPCAbrD84zs7JMCxW1yag8PjyZtBBo4JhxABrw3wbxnmFPepw/q1/cOCIdeyAA+fH1HwxFtcTQ4dERGt27dfHx80JIBgTkUHDoiA6SPjl7q7Iz3ewkQoePAoS8yPD09p0+fDgnAXNDCoVo0bE/HbS/gk08+dXZGvW1A/I4Ax4sXL+CuVfhbeFBTYYmP3zhkyBCFxgLNHAEO5E+6rLIbGDgpOHiuVSPOU33DAXtGRET4yZNZOMVtHNW4cQEmU1LjdpwtOoYDyIA9Q19k7Njx1xYtWuBEoXFUeoWDyGicS81bdAkHkaE5B5ID6g8OIkMykS8bNT7oDA4iQ+P82xxOT3AQGTZTqX2nbuAgMrRPflMj6gaOxYujdHTXOn78hJ0703R01yrJiT7gWLt2TVbWCckFIGyEJ10pKakIA1Mbkg7g+OKLgwcPHlC7MFH2AQHjHWDPMKuHHY6Kiqdbt35sjhX/EfaM1NQd+ONUGCF2OEwmU01NjcLFyJpx6XCM64yGUqGGo76+LpP1P8pruEgOddgzHOM6o6FWqOHIysqqr69vGC7OOpChrzdqCmVEDUdBQYHCZQg0c1QyQFLUcPz0038gRMzFgckA2VHD8ejRIwgRbXG8K1ArqVHD0bJlS6tw8ZzCnuF4V6BW8qKGw9XV1SpcJKdAhsM86ZKV1An3fwDo5eVlI3RRXUAG3JuImp3nvKh3jnff9eaphZK5gAwj7BlmKVDDAe8pUH2yABkG2TN0AIeLi8uMGTPNgQo/AhnG2TPMaqPeOSDERYsi3dzcoCK2ABmG2jPMamOHo3379uHhEeZYRR3h081oe4ZZauxwQJTTpk2Do6gCe4YjvYVXJaMO4OjSxWPo0KGqVqWVMZABnyZWv+2n1eD4x9EBHCBi166/giPn4ufnB3uGYckAtfUBx+PHjyFWngXISEvbjfn5PQc1dABHRcXTq1evcNDCMgWRYZZCB3BkZGTw/JUfIsNMBhyxw1FcXJyeng6B8in+/uPS0/ca/NPEIjVqOMrLy2fPnllZWWEJt1krsGfAvUmzTqGvwfHCUVpaOmvWjLt37/IRlPaMxjprCEfjwdlbrl27GhDgf+3aNfYh1HjSniGpFkY4cnJyJk+eVFJSIhmx5o1ABt21SqqKCw64K1m3bm1Y2AKoSIZr1Th4sNfw4cOtGlWd0qeJDbkQwXHlyr/Hjn3/wIEMG+Gau3r37p2cnFJUdPf48ROHD//thx8Kly79MzxlN/cqP86cOSstbZdye6NZooCjtrbWZEqcOHFCUVFRkwmIiFh0+vSZDz4ItFh26tQpOnrJxYuX4F6jR4+elnbbleXLV2zZoptv4dpeSzP1iodj3769Pj6jUlNTlKxw27aE2NiVcpYTJkw8e/bcunXr3d3d5WygffLkKWAWGRkFdSo2FBAJx5EjhwGL+PgNZWVlNkK0dC1ZsjQoKMhyKleZN29+QcF5kylpypSpAwYMcHNza9OmTa9evXx9fTdsiP/++4tJSX9RvsE4GfiPADjq6ur27t3j7T1y+fKYe/fuKRQ/MHASwKHQ2NXVFcgAPrKzc65cuXbjxq0zZ/65f/+BuXNDunbtqnAQLmaoJ+ENB1xvjhw5fOPG+AcPHigXZsSIEdu3Jyu3J0tNFOAHB2wSkycHwp3q06dPVYXu4uKSmGhS5ULGmijACY5bt26NGze2sLCQIehly2LoEoFBN/tdOMERGrqgurqaIdyBAweGhS1kcCQX+xXgAQdcZ9y9W8wWa0JCIpsjedmvAA848vJy2QL98MM/wQNyNl/ysl8BHnDcuXOHIdC2bduuWBHL4EguWinAAw6WWJ2c4PF2hw4d2HzJSxMFeMABTyfVxvrmm+7wVkytF9lrqwAPON57b4zaoIODg1u1aqXWi+y1VYAHHHBd6eHhoSruOXOCVdmTcXMowAOO1q1bx8dvUh799OnTO3furNyeLJtJAR5wQOj+/v5Tpyr6PjQ8LIdLUXChIlwBTnDAOuH9CCACFdtl/foNnTt3sW1DvXwU4AcHrCctbXdMzHKoyBV4z47nn/KRCxJvu9aRcYUDgo+KWpybm+ftPQrqViUubo3JlGTVSKcCFeANByy1b99+X3751YkTWQsXho8ePRquRTZsiC8oOB8aGga9VPAoIAAO8+IHDRq8atXqffsy4Fpk7tyQ7t27m9vpiEcBYXDgkYAikVOA4JBThtpx//PWlB+xCtDOIVZ/1LMbAg7UGUAcHMGBODmiQyM4RGcA8fwEB+LkiA6N4BCdAcTzExyIkyM6NIJDdAYQz09wIE6O0NBgcoIDRKAirQDBIa0LtYICBAeIQEVaAYJDWhdqBQUIDhCBirQCBIe0LtQKChAcIAIVaQUIDmld5FsN1ENwGCjZapdKcKhVzED2BIeBkq12qQSHWsUMZE9wGCjZapdKcKhVzED2BIeBkq12qdrBoXZmskevAMGBPkXiAiQ4xGmPfmaCA32KxAVIcIjTHv3MBAf6FIkL8H8AAAD//xpI3YMAAAAGSURBVAMA2c7VmHSUDBsAAAAASUVORK5CYII=';

const PERFIL = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadContent</key>
  <array>
    <dict>
      <key>PayloadType</key><string>com.apple.webClip.managed</string>
      <key>PayloadVersion</key><integer>1</integer>
      <key>PayloadIdentifier</key><string>ar.santateresita.app.icono</string>
      <key>PayloadUUID</key><string>6E0C5B52-3B0F-4C39-9D6B-0B6B6E0F6A11</string>
      <key>PayloadDisplayName</key><string>Santa Teresita</string>
      <key>Label</key><string>Santa Teresita</string>
      <key>URL</key><string>${URL_APP}</string>
      <key>FullScreen</key><true/>
      <key>IgnoreManifestScope</key><true/>
      <key>IsRemovable</key><true/>
      <key>Precomposed</key><true/>
      <key>Icon</key><data>${ICONO}</data>
    </dict>
  </array>
  <key>PayloadType</key><string>Configuration</string>
  <key>PayloadVersion</key><integer>1</integer>
  <key>PayloadIdentifier</key><string>ar.santateresita.app</string>
  <key>PayloadUUID</key><string>B1C7A3D4-52E9-4F0A-8C1D-7E2F9A40C622</string>
  <key>PayloadDisplayName</key><string>Santa Teresita</string>
  <key>PayloadOrganization</key><string>Santa Teresita Pastas</string>
  <key>PayloadDescription</key><string>Agrega el ícono de Santa Teresita a la pantalla de inicio. No cambia ninguna otra cosa del teléfono.</string>
  <key>PayloadRemovalDisallowed</key><false/>
</dict>
</plist>
`;

export const dynamic = 'force-static';

export function GET() {
  return new Response(PERFIL, {
    headers: {
      'Content-Type': 'application/x-apple-aspen-config',
      'Content-Disposition': 'attachment; filename="santa-teresita.mobileconfig"',
    },
  });
}
