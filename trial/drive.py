import os,sys,socket,time,subprocess as sp,json,re,csv
from PIL import Image
out=sys.argv[1]
password=sys.stdin.read()
system=os.environ['SYSTEM']
fedora=system.startswith('fedora')
mint=system.startswith('mint')
cmd='qemu-system-x86_64 -enable-kvm -cpu host -smp 4 -m 8G -vga virtio -display none -usb -device usb-tablet -nic user,model=virtio-net-pci -drive file=disk,if=virtio,format=raw -kernel vmlinuz -initrd initrd.img -qmp unix:monitor,server=on,wait=off -serial file:console -serial file:observed -append'.split()+['root=/dev/vda rw rootfstype=ext4 console=tty0 console=ttyS0,115200 rd.luks=0 rd.md=0']
if not fedora and not mint:
 cmd[cmd.index('-kernel'):cmd.index('-qmp')]=['-cdrom','seed.iso']
 cmd=cmd[:-2]
os.mkfifo('ctrl.in');os.mkfifo('ctrl.out')
cmd.extend(['-serial','pipe:ctrl'])
vm=sp.Popen(cmd)
print('VM',vm.pid,flush=True)
time.sleep(3)
s=socket.socket(socket.AF_UNIX)
s.connect('monitor')
f=s.makefile('rb')
f.readline()
def q(name,**args):
 s.sendall(json.dumps(dict(execute=name,arguments=args)).encode()+b'\n')
 while True:
  r=json.loads(f.readline())
  if 'error' in r: raise ValueError(r)
  if 'return' in r: return r['return']
q('qmp_capabilities')
def key(k,t=.18):
 q('human-monitor-command',**{'command-line':'sendkey '+k+' 70'})
 time.sleep(t)
def typeit(st):
 for c in st:key({' ':'spc','.':'dot','/':'slash','-':'minus','~':'shift-grave'}.get(c,c))
def click(x,y,count=1):
 print('click',x,y,flush=True)
 def send(*a):q('input-send-event',events=list(a))
 send(*[dict(type='abs',data=dict(axis=a,value=int(v*32767/d))) for a,v,d in zip('xy',[x,y],size)])
 time.sleep(.35)
 for b in [True,False]*count:
  send(dict(type='btn',data=dict(button='left',down=b)))
  time.sleep(.055)
n=0
def wait(event,seconds):
 for _ in range(seconds):
  status=open('observed',errors='ignore').read()
  if 'SETUP_FAILED' in status or 'INCOMPLETE' in status:break
  if event in status:return
  time.sleep(1)
 raise RuntimeError('Guest did not reach '+event)
try:
 for i in [1]:
  wait('MENU'+str(i),1800 if i==1 else 260)
  time.sleep(20 if i==1 else 2)
  key('esc',1);key('meta_l',2);typeit('regular staff');time.sleep(6)
  q('screendump',filename=os.path.abspath('frame.ppm'))
  for attempt in range(3):
   Image.open('frame.ppm').save(f'{out}/menu{i}-{attempt}.png')
   if 'regular' in sp.check_output(['tesseract','frame.ppm','stdout','--psm','11'],text=True,stderr=sp.DEVNULL).lower():break
   key('esc',1);key('esc',1);key('meta_l',2);typeit('regular staff');time.sleep(6)
   q('screendump',filename=os.path.abspath('frame.ppm'))
  key('ret',4)
  q('screendump',filename=os.path.abspath('frame.ppm'))
  Image.open('frame.ppm').save(f'{out}/window{i}.png')
 wait('SCREEN',125)
 q('screendump',filename=os.path.abspath('frame.ppm'))
 Image.open('frame.ppm').save(f'{out}/updated.png')
 wait('FINISHED',90)
finally:
 if vm.poll() is None and 'qemu-system-x86_64' in sp.check_output(['ps','-o','args=','-p',str(vm.pid)],text=True):
  q('quit')
  vm.wait(timeout=30)
 if not fedora and "DESKTOP_READY" not in open("observed",errors="ignore").read():print(open("observed",errors="ignore").read()[-850:])
 for line in open('observed',errors='ignore'):
  if line.startswith(('TypeError:', 'ERR_', 'Error:', 'RESULT ', 'STEP ','MENU','PASS ','SYSTEM ','SETUP_FAILED','BOOT ','INSTALL ','POLICY ')):print(line.strip())
