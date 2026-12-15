import { Modal, type ModalProps } from '../ui/Modal';
import './launchDialog.css';

export function LaunchDialog({width=820,...props}:ModalProps) {
  return <Modal {...props} width={width}/>;
}
